// Conversa por voz ao vivo com a assistente do painel (OpenAI Realtime). O áudio vai direto do aparelho para a OpenAI;
// a chave fica aqui, e toda ação passa pela mesma validação dos comandos escritos.
import { TOOLS as COMMANDS, instructions, runner } from './comando.js';
import { fit, tool } from './ia.js';

// US$ por milhão de tokens: [entrada, entrada em cache, saída]. O GPT-4o Realtime foi desligado em maio de 2026; estes são os sucessores.
const PRICE = {
  'gpt-realtime-2.1': { audio: [32, 0.4, 64], text: [4, 0.4, 24] },
  'gpt-realtime-2.1-mini': { audio: [10, 0.3, 20], text: [0.6, 0.06, 2.4] },
};
const HEAR_USD = 0.0045 / 60; // transcrição da fala, por segundo
export const VOICE_MODELS = Object.keys(PRICE);
export const MAX_MINUTES = 15;

const TOOLS = [
  ...COMMANDS.map((t) => (t.input_schema.properties.telefone ? { ...t, input_schema: { ...t.input_schema, properties: { ...t.input_schema.properties,
    telefone: { type: ['string', 'null'], description: 'telefone com DDD, só números, exatamente como ela falou, ou null' } } } } : t)),
];
// Estas três acontecem na tela; veja public/aovivo.js.
const SCREEN = [
  tool('confirmar_preparados', 'Confirma os itens que estão na tela. Use só depois que ela disser claramente que confirma.'),
  tool('descartar_preparados', 'Descarta os itens que estão na tela esperando confirmação.'),
  tool('encerrar_conversa', 'Desliga a conversa. Use quando ela se despedir ou disser que é só isso, depois de se despedir.'),
];

const LIVE = `<conversa_ao_vivo>
Esta é uma conversa por voz em tempo real. Fale em português do Brasil, com sotaque brasileiro, em tom caloroso, leve e ágil, como uma colega de confiança. Uma ou duas frases por vez, sem listas. Diga horas e valores por extenso, de um jeito natural. Se ela interromper, pare e siga o novo assunto.
Nunca diga preço, horário livre, valor do caixa ou dado de cliente sem consultar. Antes de uma consulta, no máximo uma palavra curta, como "deixa eu ver".
Repita em voz alta o telefone que ela ditar, para conferir. Em conversa ao vivo não existem TEL1 e TEL2: use os números falados.
Depois de preparar algo, diga o que preparou e pergunte se confirma. Quando ela confirmar, use confirmar_preparados. Só diga que está feito depois que a ferramenta responder que foi feito.
Se ouvir só barulho, secador ou conversa com outra pessoa, não responda nem execute nada.
</conversa_ao_vivo>`;

export function liveSession(desk, model, note) {
  return {
    type: 'realtime', model, output_modalities: ['audio'], instructions: `${instructions(desk)}\n\n${LIVE}\n\n${note}`,
    audio: {
      input: { noise_reduction: { type: 'far_field' }, transcription: { model: 'gpt-transcribe', languages: ['pt'] }, turn_detection: { type: 'semantic_vad', eagerness: 'auto', create_response: true, interrupt_response: true } },
      output: { voice: 'marin' },
    },
    tools: [...TOOLS, ...SCREEN].map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.input_schema })), tool_choice: 'auto',
    max_output_tokens: 2048,
    // Conversa longa não encarece sem fim: o começo sai da memória aos poucos.
    truncation: { type: 'retention_ratio', retention_ratio: 0.7, token_limits: { post_instructions: 8000 } },
  };
}

/** Uma ação pedida por voz. Erros de validação voltam como texto, para ela explicar ou perguntar o que falta. */
export function liveTool(desk, name, args) {
  const actions = [];
  try {
    const run = runner(desk, (kind, data) => { actions.push(desk.check(kind, data)); return 'Preparado e mostrado na tela. Falta ela confirmar.'; }, (phone) => phone);
    return { output: run(name, fit(TOOLS, { name, input: args })) ?? { ok: true }, actions };
  } catch (e) {
    if (!e.status) console.error('Ferramenta da voz:', e);
    return { output: { erro: e.status ? e.message : 'Não foi possível fazer isso agora.' }, actions: [] };
  }
}

/** Gasto estimado, pelo consumo que a OpenAI informa a cada resposta. */
export function liveCost(model, usage, seconds) {
  const n = (v) => (Number.isFinite(v) && v > 0 ? Math.min(v, 2e5) : 0);
  const i = usage?.input_token_details ?? {}, o = usage?.output_token_details ?? {}, hit = i.cached_tokens_details ?? {};
  return ['audio', 'text'].reduce((sum, k) => {
    const all = n(i[`${k}_tokens`]), cached = Math.min(all, n(hit[`${k}_tokens`])), [fresh, read, out] = PRICE[model][k];
    return sum + ((all - cached) * fresh + cached * read + n(o[`${k}_tokens`]) * out) / 1e6;
  }, Math.min(n(seconds), 3600) * HEAR_USD);
}

export function openai(key, { fetcher = fetch, maxMs = MAX_MINUTES * 60_000 } = {}) {
  const send = (path, body) => fetcher(`https://api.openai.com/v1/realtime/calls${path}`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body, signal: AbortSignal.timeout(20_000) });
  /** Abre a chamada e devolve a resposta SDP. O servidor desliga no tempo máximo, mesmo que o aparelho suma. */
  return async function connect(sdp, session) {
    const form = new FormData();
    form.set('sdp', sdp); form.set('session', JSON.stringify(session));
    let r, answer;
    try { r = await send('', form); answer = await r.text(); } catch (e) { r = { ok: false, status: 0 }; answer = e.message; }
    if (!r.ok) {
      console.error('Voz ao vivo indisponível:', r.status, answer.slice(0, 300));
      const why = r.status === 401 ? 'A OpenAI não aceitou a chave. Confira no servidor.'
        : /insufficient_quota|billing/.test(answer) ? 'A conta da OpenAI está sem créditos.' : r.status === 429 ? 'A OpenAI está ocupada. Tente em instantes.' : 'A conversa ao vivo não respondeu. Use o botão Falar um comando.';
      throw Object.assign(new Error(why), { status: 502 });
    }
    const id = r.headers.get('location')?.split('/').pop();
    if (/^[\w-]+$/.test(id ?? '')) setTimeout(() => send(`/${id}/hangup`).catch(() => {}), maxMs).unref();
    return answer;
  };
}

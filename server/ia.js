// Conversa com o modelo de linguagem. Só este arquivo conhece a API; as ações ficam em conversa.js e comando.js.
const DAY_USD = { 'claude-opus-5-6': [4, 20, 0.2, 5], 'claude-haiku-5-5': [0.1, 0.5, 0.01, 0.125] }; // US$ por milhão: entrada, saída, cache lido, cache gravado
const TTL = 45 * 60_000, MAX_TALKS = 300, MAX_TURNS = 40, MAX_STEPS = 6;

export const MODELS = Object.keys(DAY_USD);

/** Chamada real, com a biblioteca oficial. Só é carregada quando há chave. */
export function anthropic(apiKey, model) {
  let client;
  return async (params) => {
    client ??= import('@anthropic-ai/sdk').then(({ default: Anthropic }) => new Anthropic({ apiKey, timeout: 45_000, maxRetries: 1 }));
    const api = await client;
    if (!model.startsWith('claude-opus')) return api.messages.create({ model, ...params });
    // Se os filtros de segurança recusarem por engano, outro modelo responde na mesma chamada.
    return api.beta.messages.create({ model, ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
  };
}

/**
 * Conversas ficam só na memória e somem em 45 minutos. O texto do sistema e as ferramentas são congelados
 * no começo de cada uma e o histórico só cresce: a API confere isso, e o cache fica mais barato.
 */
export function createBrain({ create, model, clock = Date.now, onUsage = () => {} }) {
  const talks = new Map();
  const sweep = () => { for (const [id, c] of talks) if (clock() - c.at > TTL) talks.delete(id); };

  function open(id, make) {
    sweep();
    let c = talks.get(id);
    if (!c || c.turns >= MAX_TURNS) {
      if (talks.size >= MAX_TALKS) talks.delete(talks.keys().next().value);
      c = { id: crypto.randomUUID(), messages: [], turns: 0, busy: false, phones: [], ...make() };
      talks.set(c.id, c);
    }
    c.at = clock();
    return c;
  }

  /** Uma fala da pessoa até a resposta final. `note` leva o que muda a cada fala: hora e situação. */
  async function say(c, text, note, run) {
    if (c.busy) throw Object.assign(new Error('Ainda estou respondendo a mensagem anterior.'), { status: 429 });
    c.busy = true;
    const start = c.messages.length;
    try {
      c.messages.push({ role: 'user', content: text }, { role: 'system', content: note });
      for (let step = 0; step < MAX_STEPS; step++) {
        const r = await create({
          max_tokens: 8000, output_config: { effort: 'low' }, cache_control: { type: 'ephemeral' },
          system: [{ type: 'text', text: c.system, cache_control: { type: 'ephemeral' } }], tools: c.tools, messages: [...c.messages],
        });
        const u = r.usage ?? {}, [i, o, read, write] = DAY_USD[model] ?? [4, 20, 0.2, 5];
        onUsage(((u.input_tokens ?? 0) * i + (u.output_tokens ?? 0) * o + (u.cache_read_input_tokens ?? 0) * read + (u.cache_creation_input_tokens ?? 0) * write) / 1e6);
        // Recusa, corte ou formato inválido: nada é executado, e as regras fixas assumem.
        if (r.stop_reason !== 'tool_use' && r.stop_reason !== 'end_turn') throw new Error(`resposta interrompida: ${r.stop_reason}`);
        c.messages.push({ role: 'assistant', content: r.content });
        if (r.stop_reason === 'end_turn') {
          c.turns++;
          return r.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
        }
        c.messages.push({ role: 'user', content: r.content.filter((b) => b.type === 'tool_use').map((b) => {
          try { return { type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(run(b.name, b.input) ?? { ok: true }) }; } catch (e) {
            if (!e.status) console.error('Ferramenta da IA:', e);
            return { type: 'tool_result', tool_use_id: b.id, is_error: true, content: e.status ? e.message : 'Não foi possível fazer isso agora.' };
          }
        }) });
      }
      throw new Error('passos demais');
    } catch (e) {
      c.messages.length = start; // a fala que falhou não fica no histórico
      throw e;
    } finally { c.busy = false; }
  }
  return { open, say };
}

/** Ferramenta com formato garantido: todo campo é obrigatório; o que pode faltar aceita null. */
export const tool = (name, description, properties = {}) => ({ name, description, strict: true,
  input_schema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false } });
export const T = {
  text: (description) => ({ type: 'string', description }), maybe: (description) => ({ type: ['string', 'null'], description }),
  int: (description) => ({ type: 'integer', description }), maybeInt: (description) => ({ type: ['integer', 'null'], description }),
  bool: (description) => ({ type: 'boolean', description }), ids: (description) => ({ type: 'array', items: { type: 'integer' }, description }),
};

const PHONE = /(?:\+?55[\s.-]*)?\(?\b0?(\d{2})\)?[\s.-]*(9?[\s.-]?\d{4})[\s.-]*(\d{4})\b/g;
/** Troca telefones por TEL1, TEL2...: o número fica no nosso servidor e não vai para a IA. */
export function hidePhones(text, phones) {
  return text.replace(PHONE, (_, a, b, c) => {
    const phone = (a + b + c).replace(/\D/g, '');
    if (!phones.includes(phone)) phones.push(phone);
    return `TEL${phones.indexOf(phone) + 1}`;
  });
}
export const realPhone = (label, phones) => phones[Number(/^TEL(\d+)$/.exec(label ?? '')?.[1]) - 1] ?? null;
/** Garante que nenhum rótulo interno apareça para as pessoas. */
export const showPhones = (text, phones) => text.replace(/\bTEL(\d+)\b/g, (t, n) => (phones[n - 1] ? phones[n - 1].replace(/^(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3') : t));

// Conversa com o modelo de linguagem. Só este arquivo conhece a API; as ações ficam em conversa.js e comando.js.
const DAY_USD = { 'claude-opus-5-6': [4, 20, 0.2, 5], 'claude-haiku-5-5': [0.1, 0.5, 0.01, 0.125] }; // US$ por milhão: entrada, saída, cache lido, cache gravado
const TTL = 45 * 60_000, MAX_TALKS = 300, MAX_TURNS = 40, MAX_STEPS = 6;

export const MODELS = Object.keys(DAY_USD);
DAY_USD.gratis = [0, 0, 0, 0];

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
  async function say(c, text, note, run, check = () => null) {
    if (c.busy) throw Object.assign(new Error('Ainda estou respondendo a mensagem anterior.'), { status: 429 });
    c.busy = true;
    const start = c.messages.length;
    let fixed = false;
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
          const reply = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim(), wrong = check(reply);
          if (!wrong) { c.turns++; return reply; }
          if (fixed) throw Object.assign(new Error(`resposta reprovada: ${wrong}`), { rejected: true });
          fixed = true;
          c.messages.push({ role: 'user', content: `[Conferência automática, a pessoa não viu sua última resposta] ${wrong} Refaça a resposta para a pessoa, usando ferramentas se precisar, sem citar esta conferência.` });
          continue;
        }
        c.messages.push({ role: 'user', content: r.content.filter((b) => b.type === 'tool_use').map((b) => {
          try { return { type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(run(b.name, fit(c.tools, b)) ?? { ok: true }) }; } catch (e) {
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

/** Confere e ajusta o que o modelo mandou. Modelos abertos erram o formato mais vezes. */
function fit(tools, { name, input }) {
  const t = tools.find((x) => x.name === name), bad = (m) => { throw Object.assign(new Error(m), { status: 400 }); };
  if (!t) bad('Essa ferramenta não existe.');
  const int = (v) => (typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v) : v);
  return Object.fromEntries(Object.entries(t.input_schema.properties).map(([k, p]) => {
    const types = [p.type].flat();
    let v = input?.[k];
    if (v === undefined || v === '' || v === 'null') v = null;
    if (v === null) return types.includes('null') ? [k, null] : p.type === 'string' ? [k, ''] : bad(`Falta o campo ${k}.`);
    if (types.includes('integer')) { v = int(v); if (!Number.isInteger(v)) bad(`O campo ${k} deve ser um número inteiro.`); }
    if (p.type === 'array') {
      if (typeof v === 'string') v = v.replace(/[[\]\s]/g, '').split(',');
      v = [v].flat().map(int); if (!v.length || !v.every(Number.isInteger)) bad(`O campo ${k} deve ter números de id.`);
    }
    if (types.includes('string')) v = String(v);
    return [k, v];
  }));
}

const cash = (s) => [...s.matchAll(/R\$\s?(\d[\d.]*(?:,\d{1,2})?)|(\d[\d.]*(?:,\d{1,2})?)\s*reais/gi)].map((m) => Math.round(Number((m[1] ?? m[2]).replace(/\.(?=\d{3})/g, '').replace(/\.$/, '').replace(',', '.')) * 100));
const clocks = (s) => [...s.matchAll(/(?<!\d)([01]?\d|2[0-3])(?::([0-5]\d)|\s?h(?:oras?)?(?![a-zà-ú])\s?([0-5]\d)?)/gi)].map((m) => Number(m[1]) * 60 + Number(m[2] ?? m[3] ?? 0));
/** Valores e horários da resposta precisam existir nos fatos, nas consultas ou na fala da pessoa. */
export function invented(reply, c) {
  const said = c.messages.filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content).join('\n');
  const known = [c.system, said, ...c.messages.filter((m) => m.role === 'user' && Array.isArray(m.content)).flatMap((m) => m.content.map((b) => b.content))].join('\n');
  const money = new Set(cash(known)), times = new Set(clocks(known));
  for (const [n] of said.matchAll(/\d+/g)) { const p = Number(n); if (p < 24) times.add(p * 60).add((p + 12) * 60); if (p < 1e6) money.add(p * 100); }
  if (cash(reply).some((v) => !money.has(v))) return 'Você citou um valor que não está nas informações. Use só preços da lista ou de calcular_orcamento.';
  if (clocks(reply).some((v) => v >= 360 && !times.has(v))) return 'Você citou um horário que não veio da agenda. Consulte os horários livres antes.';
  return null;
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

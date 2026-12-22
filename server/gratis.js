// IA gratuita: modelos abertos na Cloudflare (Workers AI). Fala o mesmo formato que ia.js espera.
// A cota grátis é de 10.000 unidades por dia e zera à meia-noite UTC. Paramos antes, para nunca haver cobrança.
export const FREE = { // unidades por milhão de tokens: entrada, saída
  '@cf/google/gemma-4-26b-a4b-it': [9091, 27273],
  '@cf/zai-org/glm-4.7-flash': [5500, 36400],
};
export const FREE_MODELS = Object.keys(FREE);
export const DAILY = 9000, CLIENTS = 7600; // o final da cota fica guardado para os comandos da profissional

/** Tipos com null confundem modelos abertos: viram campos opcionais, e ia.js completa o que faltar. */
export function plain({ name, description, input_schema: s }) {
  const properties = {}, required = [];
  for (const [k, p] of Object.entries(s.properties)) {
    const optional = Array.isArray(p.type);
    properties[k] = optional ? { ...p, type: p.type[0], description: `${p.description} (omita se não houver)` } : p;
    if (!optional) required.push(k);
  }
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } };
}

export function toChat(system, messages) {
  const out = [{ role: 'system', content: system.map((x) => x.text).join('\n') }];
  for (const m of messages) {
    if (m.role === 'system') out.at(-1).content += `\n\n[Situação informada pelo sistema]\n${m.content}`;
    else if (typeof m.content === 'string') out.push({ role: 'user', content: m.content });
    else if (m.role === 'assistant') {
      const calls = m.content.filter((b) => b.type === 'tool_use');
      out.push({ role: 'assistant', content: m.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'),
        ...(calls.length && { tool_calls: calls.map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input) } })) }) });
    } else out.push(...m.content.map((b) => ({ role: 'tool', tool_call_id: b.tool_use_id, content: (b.is_error ? 'ERRO: ' : '') + b.content })));
  }
  return out;
}

export const fault = (message, extra) => Object.assign(new Error(message), { headers: {}, ...extra });

/** Da resposta no formato aberto para o que ia.js espera. */
export function fromChat(choice) {
  const m = choice?.message;
  if (!m || choice.finish_reason === 'length') throw fault('resposta cortada');
  const said = String(m.content ?? '').replace(/<think>[^]*?<\/think>/g, '').trim();
  const calls = (m.tool_calls ?? []).map((c) => {
    const a = c.function?.arguments;
    return { type: 'tool_use', id: c.id || crypto.randomUUID(), name: c.function?.name, input: typeof a === 'string' ? JSON.parse(a || '{}') : a ?? {} };
  });
  if (!calls.length && (!said || /<\|?\/?(tool|channel|think|arg_)|"(name|arguments)"\s*:/i.test(said))) throw fault('resposta fora do formato');
  return { stop_reason: calls.length ? 'tool_use' : 'end_turn', usage: {}, content: [...(said ? [{ type: 'text', text: said }] : []), ...calls] };
}

/** `meter` guarda o uso do dia: used() e add(unidades). */
export function cloudflare({ account, token, first = FREE_MODELS[0], only = false, fetcher = fetch, timeout = 12_000 }) {
  const order = only ? [first] : [first, ...FREE_MODELS.filter((m) => m !== first)];
  return (meter) => async ({ system, tools, messages }) => {
    if (meter.used() >= DAILY) throw fault('cota grátis do dia usada', { status: 429 });
    const body = { messages: toChat(system, messages), tools: tools.map(plain), max_tokens: 1200, chat_template_kwargs: { enable_thinking: false } };
    let last;
    for (const model of order) {
      try { return await ask(model, body, meter); } catch (e) {
        last = e;
        if (e.final) throw e;
        console.error(`IA ${model}:`, String(e.message).slice(0, 160));
      }
    }
    throw last;
  };

  async function ask(model, body, meter) {
    const r = await fetcher(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1/chat/completions`, {
      method: 'POST', signal: AbortSignal.timeout(timeout), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ model, ...body }) });
    const raw = await r.text();
    if (!r.ok) {
      if (/\b3036\b|daily free allocation/i.test(raw)) { meter.add(DAILY); throw fault('cota grátis do dia usada', { status: 429, final: true }); }
      throw fault(`HTTP ${r.status} ${raw.slice(0, 200)}`, { status: r.status, final: r.status === 401 });
    }
    const d = JSON.parse(raw), choice = d.choices?.[0], u = d.usage ?? {};
    const [i, o] = FREE[model];
    // Sem contagem na resposta, estima por cima: melhor parar cedo do que passar da cota.
    meter.add(((u.prompt_tokens ?? JSON.stringify(body).length / 3) * i + (u.completion_tokens ?? 400) * o) / 1e6);
    return fromChat(choice);
  }
}

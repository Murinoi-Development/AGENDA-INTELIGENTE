// IA gratuita: faz a prova e escolhe o modelo. IA paga: confere a chave com uma pergunta curta, por menos de dois centavos de dólar.
import { DatabaseSync } from 'node:sqlite';
import { choose } from './prova.js';
import { MODELS, anthropic } from './ia.js';
import { TOOLS as chat } from './conversa.js';
import { TOOLS as command } from './comando.js';

if (process.env.CF_TOKEN) {
  const options = { account: process.env.CF_CONTA, token: process.env.CF_TOKEN }, meter = { units: 0 }, errors = [];
  console.error = (...a) => errors.push(a.join(' '));
  const all = await choose(options, meter);
  // O que a prova gastou conta na cota de hoje.
  const db = new DatabaseSync(process.env.DB_PATH || 'data/agenda.db');
  try {
    const u = JSON.parse(db.prepare(`SELECT value FROM settings WHERE key = 'ai_usage'`).get()?.value ?? '{}'), utc = new Date().toISOString().slice(0, 10);
    db.prepare(`INSERT INTO settings (key, value) VALUES ('ai_usage', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify({ day: '', messages: 0, usd: 0, month: '', month_usd: 0, ...u, utc, units: (u.utc === utc ? u.units : 0) + meter.units }));
  } finally { db.close(); }
  for (const r of all) {
    console.log(`\n${r.model.split('/').pop()}: acertou ${r.score} de ${r.total}, ${r.seconds.toFixed(1).replace('.', ',')} s por resposta`);
    for (const x of r.results) console.log(`  ${x.ok ? 'ok   ' : 'falha'} ${x.name}`);
  }
  if (all[0].score < 5) {
    const log = errors.join('\n');
    console.log(/HTTP 40[13]/.test(log) ? '\nA Cloudflare não aceitou o código da conta ou o token. Confira os dois.' : /cota/.test(log) ? '\nA cota grátis de hoje acabou. Ela se renova às 21h.' : `\nNenhum modelo passou na prova. Último aviso: ${(errors.at(-1) ?? 'nenhum').slice(0, 300)}`);
    process.exit(1);
  }
  console.log(`\nMODELO=${all[0].model}`);
  process.exit(0);
}

const { ANTHROPIC_API_KEY: key, IA_MODELO: model = MODELS[0] } = process.env;
if (!key) { console.error('Sem chave da IA.'); process.exit(1); }
try {
  for (const tools of [chat, command]) {
    const r = await anthropic(key, model || MODELS[0])({ max_tokens: 2000, output_config: { effort: 'low' }, cache_control: { type: 'ephemeral' }, tools,
      system: [{ type: 'text', text: 'Você atende um salão. Responda em uma frase curta, sem usar ferramentas.' }],
      messages: [{ role: 'user', content: 'Oi, tudo bem?' }, { role: 'system', content: 'Agora: teste de instalação.' }] });
    if (!['end_turn', 'tool_use'].includes(r.stop_reason)) throw new Error(`resposta interrompida: ${r.stop_reason}`);
  }
  console.log('IA funcionando.');
} catch (e) {
  const why = { 401: 'A chave não foi aceita. Confira se copiou inteira.', 403: 'A chave não tem permissão para este modelo.', 404: 'O modelo escolhido não está disponível para esta conta.', 429: 'Limite de uso atingido. Espere um pouco ou aumente o limite na conta da Anthropic.' }[e.status];
  console.error(why ?? `A IA respondeu com erro${e.status ? ` ${e.status}` : ''}: ${String(e.message).slice(0, 300)}`);
  if (/credit balance/i.test(e.message)) console.error('Adicione créditos em platform.claude.com > Billing.');
  process.exit(1);
}

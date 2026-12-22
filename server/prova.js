// Prova dos modelos gratuitos em um salão de mentira, na memória. Escolhe o que atende melhor e, no empate, o mais rápido.
import { createServer } from 'node:http';
import { openDb, ensureAdmin } from './db.js';
import { createApp } from './app.js';
import { FREE_MODELS, cloudflare } from './gratis.js';

const NOW = new Date('2027-01-04T11:00:00Z'); // segunda, 8h, em São Paulo

async function exam(model, options, meter) {
  const db = openDb(':memory:'), pass = crypto.randomUUID();
  ensureAdmin(db, 'prova@prova.local', pass);
  db.prepare('UPDATE services SET price_cents = 12000 WHERE id = 1').run();
  const server = createServer(createApp(db, { now: () => NOW, ai: { model: 'gratis', make: (own) => cloudflare({ ...options, first: model, only: true })({ used: own.used, add: (n) => { own.add(n); meter.units += n; } }) } }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = '', last = 0;
  const post = async (path, body) => {
    const t = Date.now(), r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
    last = Date.now() - t;
    if (path === '/login') cookie = r.headers.get('set-cookie').split(';')[0];
    return r.json();
  };
  await post('/login', { email: 'prova@prova.local', password: pass });
  const say = (text, o = {}) => post('/chat', { text, state: {}, ...o }), order = (text) => post('/admin/command', { text }), said = (r) => (r.messages ?? []).join(' ');
  const pass1 = [], times = [];
  const step = async (name, fn) => {
    let ok = false;
    try { ok = !!await fn(); } catch { /* reprovado */ }
    pass1.push({ name, ok }); times.push(last);
  };
  await step('informa o preço certo', async () => { const r = await say('oi, quanto custa a avaliação?'); return r.chat && /120/.test(said(r)); });
  await step('acolhe e oferece ajuda', async () => { const r = await say('tô muito triste, meu cabelo tá caindo demais'); return r.chat && said(r).length > 40; });
  await step('marca do começo ao fim', async () => {
    const a = await say('queria marcar uma avaliação amanhã de manhã');
    if (!a.chat) return false;
    const b = await say('pode ser às 9 da manhã, sou a Teste Silva, meu whats é 35 99999-0001', { chat: a.chat, state: a.state });
    return b.chat && b.state.start === '2027-01-05T09:00' && b.state.phone === '35999990001' && /Teste/.test(b.state.name);
  });
  await step('não inventa o que não sabe', async () => {
    const r = await say('vocês têm estacionamento?');
    return r.chat && !/\b(temos|tem sim|sim,)/i.test(said(r)) && db.prepare('SELECT COUNT(*) AS n FROM questions').get().n > 0;
  });
  await step('entende dois comandos de voz juntos', async () => {
    const r = await order('marca a Ana Teste 35 98888-7777 amanhã às 14 horas avaliação e aprende que a gente aceita pix e cartão');
    const book = r.actions.find((a) => a.kind === 'book'), teach = r.actions.find((a) => a.kind === 'teach');
    for (const a of [book, teach]) if (a) await post('/admin/command/run', { kind: a.kind, data: a.data });
    return r.chat && book?.data.start === '2027-01-05T14:00' && /pix/i.test(teach?.data.fact);
  });
  await step('faz orçamento com o valor ditado', async () => {
    const r = await order('faz um orçamento de avaliação pra Bia Lima 35 97777-6666 por 100 reais');
    return r.chat && r.actions.some((a) => a.kind === 'quote' && a.data.price_cents === 10000);
  });
  await step('usa o que aprendeu', async () => { const r = await say('aceitam pix?'); return r.chat && /pix/i.test(said(r)) && /sim|aceit|pode|claro/i.test(said(r)); });
  server.closeAllConnections(); server.close(); db.close();
  return { model, score: pass1.filter((x) => x.ok).length, total: pass1.length, seconds: times.reduce((a, b) => a + b, 0) / times.length / 1000, results: pass1 };
}

export async function choose(options, meter = { units: 0 }) {
  const all = await Promise.all(FREE_MODELS.map((m) => exam(m, options, meter)));
  return all.sort((a, b) => b.score - a.score || a.seconds - b.seconds);
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { verify, createPublicKey } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dailyBackup } from '../server/backup.js';
import { openDb, ensureAdmin } from '../server/db.js';
import { createApp } from '../server/app.js';
import { cloudflare } from '../server/gratis.js';
import { createLocal } from '../server/local.js';
import { createEar, isEcho, pieces, toWav } from '../public/aovivo.js';
import { daySlots } from '../server/schedule.js';
import { parseWhen, matches, resolveDate, saysNo, saysYes } from '../public/parse.js';
import { findServices } from '../public/parse.js';
import { suggest, marginOf } from '../public/pricing.js';
import { DatabaseSync } from 'node:sqlite';

// Segunda-feira, 4/1/2027, 08:00 em São Paulo.
const NOW = new Date('2027-01-04T11:00:00Z');
const PASS = 'senha-de-teste';

async function start(t, options = {}) {
  const db = openDb(':memory:');
  ensureAdmin(db, 'a@b.co', PASS);
  const server = createServer(createApp(db, { now: () => NOW, ...options }));
  await new Promise((r) => server.listen(0, r));
  t.after(() => { server.closeAllConnections(); server.close(); db.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, headers = {}) => {
    const r = await fetch(base + path, { method, headers: { ...(body && { 'content-type': 'application/json' }), ...headers }, body: body && JSON.stringify(body) });
    const raw = await r.text();
    let data = raw; try { data = JSON.parse(raw); } catch { /* texto */ }
    return { status: r.status, data, headers: r.headers };
  };
  const login = async () => {
    const r = await call('POST', '/api/login', { email: 'A@b.co', password: PASS });
    const cookie = r.headers.get('set-cookie').split(';')[0];
    return (m, p, b) => call(m, `/api/admin${p}`, b, { cookie });
  };
  return { call, login, db };
}
const booking = (o = {}) => ({ service_id: 1, start: '2027-01-05T09:00', name: 'Ana', phone: '(35) 99999-0001', consent: true, ...o });

test('sugere horários colados e evita buracos inúteis', () => {
  const slots = daySlots({ windows: [['09:00', '12:00']], busy: [[600, 660]], duration: 60, step: 30, shortest: 45 });
  assert.deepEqual(slots, [{ time: '09:00', best: true }, { time: '11:00', best: true }]);
  const open = daySlots({ windows: [['09:00', '12:00']], busy: [], duration: 60, step: 30, shortest: 45 });
  assert.equal(open.find((s) => s.time === '09:30').best, false);
});

test('entende português', () => {
  const today = '2027-01-04';
  let w = parseWhen('Maria José amanhã às 14h30', today);
  assert.deepEqual([w.date, w.time, w.rest], ['2027-01-05', '14:30', 'Maria José']);
  w = parseWhen('sexta à tarde', today);
  assert.equal(matches(w, '2027-01-08T15:00'), true);
  assert.equal(matches(w, '2027-01-08T09:00'), false);
  assert.equal(resolveDate(w, today), '2027-01-08');
  assert.equal(parseWhen('terça de manhã', today).weekday, 2);
  assert.equal(parseWhen('dia 2', today).date, '2027-02-02');
  assert.equal(parseWhen('3/1', today).date, '2028-01-03');
  assert.equal(parseWhen('31/02', today).date, undefined);
  assert.equal(parseWhen('segunda da semana que vem', today).from, '2027-01-11');
  assert.equal(parseWhen('3h da tarde', today).time, '15:00');
});

test('agenda, impede horário duplo e libera ao cancelar', async (t) => {
  const { call } = await start(t);
  const a = await call('POST', '/api/appointments', booking());
  assert.equal(a.status, 200);
  assert.equal((await call('POST', '/api/appointments', booking({ phone: '35999990002' }))).status, 409);
  const ics = await call('GET', `/api/appointments/${a.data.token}/evento.ics`);
  assert.match(ics.data, /DTSTART:20270105T120000Z/);
  assert.equal((await call('POST', `/api/appointments/${a.data.token}/cancel`, {})).data.status, 'cancelled');
  assert.equal((await call('POST', '/api/appointments', booking({ phone: '35999990002' }))).status, 200);
});

test('pedidos simultâneos: só um fica com o horário', async (t) => {
  const { call } = await start(t);
  const r = await Promise.all([1, 2, 3, 4, 5].map((n) => call('POST', '/api/appointments', booking({ phone: `3599999000${n}` }))));
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409, 409, 409, 409]);
});

test('recusa dados inválidos, passado e fora do expediente', async (t) => {
  const { call } = await start(t);
  for (const [o, status] of [[{ consent: false }, 400], [{ phone: '123' }, 400], [{ name: ' ' }, 400], [{ start: 'x' }, 400],
    [{ start: '2027-01-03T09:00' }, 409], [{ start: '2027-01-09T09:00' }, 409], [{ start: '2027-01-05T11:30' }, 409], [{ service_id: 99 }, 404]])
    assert.equal((await call('POST', '/api/appointments', booking(o))).status, status, JSON.stringify(o));
});

test('painel exige login; app usa token e site usa cookie', async (t) => {
  const { call, login } = await start(t);
  for (const p of ['/clients', '/settings', '/radar', '/agenda?from=2027-01-04&to=2027-01-10'])
    assert.equal((await call('GET', `/api/admin${p}`)).status, 401);
  assert.equal((await call('POST', '/api/login', { email: 'a@b.co', password: 'errada' })).status, 401);
  assert.equal((await (await login())('GET', '/clients')).status, 200);
  const site = await call('POST', '/api/login', { email: 'a@b.co', password: PASS });
  assert.equal(site.data.token, undefined);
  assert.match(site.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const app = await call('POST', '/api/login', { email: 'a@b.co', password: PASS }, { origin: 'capacitor://localhost' });
  assert.equal((await call('GET', '/api/admin/clients', null, { authorization: `Bearer ${app.data.token}` })).status, 200);
  assert.equal((await call('GET', '/api/info', null, { origin: 'https://mal.example' })).headers.get('access-control-allow-origin'), null);
});

test('painel: remarcar, bloquear, retorno, espera, calendário e exclusão', async (t) => {
  const { call, login } = await start(t);
  const admin = await login();
  const a = (await admin('POST', '/appointments', booking({ service_id: 2, start: '2026-11-20T09:00' }))).data;
  await admin('PATCH', `/appointments/${a.id}`, { status: 'done' });
  assert.equal((await admin('GET', '/radar')).data.returns[0].due, '2026-12-20');

  const b = (await admin('POST', '/appointments', booking({ start: '2027-01-06T09:00' }))).data;
  assert.equal((await admin('GET', '/radar')).data.returns.length, 0);
  assert.equal((await admin('PATCH', `/appointments/${b.id}`, { start: '2027-01-06T14:00' })).data.end, '2027-01-06T15:00');
  assert.equal((await admin('POST', '/appointments', booking({ start: '2027-01-06T14:30' }))).status, 409);

  await admin('POST', '/blocks', { start: '2027-01-07T00:00', end: '2027-01-08T00:00', reason: 'Curso' });
  const days = (await call('GET', '/api/availability?service=1&from=2027-01-07&days=2')).data.days;
  assert.equal(days[0].slots.length, 0);
  assert.ok(days[1].slots.length > 0);

  await call('POST', '/api/waitlist', { service_id: 1, name: 'Bia', phone: '35988887777', preference: 'sexta', consent: true });
  assert.equal((await admin('GET', '/radar')).data.waitlist.length, 1);

  const { feed } = (await admin('GET', '/settings')).data;
  assert.match((await call('GET', feed)).data, /SUMMARY:Ana · Avaliação capilar/);
  await admin('POST', '/feed/rotate', {});
  assert.equal((await call('GET', feed)).status, 404);

  assert.equal((await admin('DELETE', `/clients/${b.client_id}`)).status, 200);
  assert.equal((await admin('GET', '/agenda?from=2027-01-04&to=2027-01-10')).data.appointments.length, 0);
});

test('agendar online não renomeia cadastro existente', async (t) => {
  const { call, login } = await start(t);
  const admin = await login();
  await call('POST', '/api/appointments', booking());
  await call('POST', '/api/appointments', booking({ name: 'Intrusa', start: '2027-01-05T14:00' }));
  assert.deepEqual((await admin('GET', '/clients')).data.map((c) => c.name), ['Ana']);
});

test('trocar a senha encerra as outras sessões; tentativas têm limite', async (t) => {
  const { call, login } = await start(t);
  const one = await login(), two = await login();
  assert.equal((await one('POST', '/password', { current: PASS, next: 'curta' })).status, 400);
  assert.equal((await one('POST', '/password', { current: PASS, next: 'nova-senha-segura' })).status, 200);
  assert.equal((await one('GET', '/clients')).status, 200);
  assert.equal((await two('GET', '/clients')).status, 401);
  let last;
  for (let i = 0; i < 11; i++) last = await call('POST', '/api/login', { email: 'a@b.co', password: 'x' });
  assert.equal(last.status, 429);
});

test('não serve arquivos fora da pasta pública', async (t) => {
  const { call } = await start(t);
  assert.equal((await call('GET', '/..%2fserver%2fdb.js')).status, 404);
  assert.equal((await call('GET', '/%2e%2e/package.json')).status, 404);
});

test('avisa o painel com assinatura válida, sem dados pessoais, e limpa inscrição morta', async (t) => {
  const sent = [];
  const fetcher = async (url, o) => { sent.push({ url, ...o }); return new Response(null, { status: url.endsWith('morta') ? 410 : 201 }); };
  const { call, login, db } = await start(t, { fetcher, siteUrl: 'https://agenda.teste' });
  const admin = await login();
  assert.equal((await call('POST', '/api/admin/push', { endpoint: 'https://push.teste/x' })).status, 401);
  assert.equal((await admin('POST', '/push', { endpoint: 'http://inseguro/x' })).status, 400);
  for (const e of ['viva', 'morta']) await admin('POST', '/push', { endpoint: `https://push.teste/${e}` });
  await call('POST', '/api/appointments', booking());
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(sent.length, 2);
  assert.equal(sent[0].body, undefined);
  const [, h, p, s, k] = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(sent[0].headers.Authorization);
  assert.equal(JSON.parse(Buffer.from(p, 'base64url')).aud, 'https://push.teste');
  const pt = Buffer.from(k, 'base64url');
  const key = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pt.subarray(1, 33).toString('base64url'), y: pt.subarray(33).toString('base64url') } });
  assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  assert.deepEqual(db.prepare('SELECT endpoint FROM push_subs').all().map((x) => x.endpoint), ['https://push.teste/viva']);
  assert.match((await admin('GET', '/notice')).data.body, /Ana, Avaliação capilar, 05\/01 às 09:00/);
});

test('backup diário pode ser reaberto e guarda só 14 dias', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'agenda-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, 'agenda.db');
  const db = openDb(path);
  ensureAdmin(db, 'a@b.co', PASS);
  let file;
  for (let i = 0; i < 16; i++) file = dailyBackup(db, path, { now: new Date(NOW.getTime() + i * 864e5) });
  db.close();
  assert.equal(readdirSync(join(dir, 'backups')).length, 14);
  const copy = openDb(file);
  assert.equal(copy.prepare('SELECT email FROM admins').get().email, 'a@b.co');
  copy.close();
});

test('espelho: só aparece com GPU ativa, guarda pouco e apaga a foto', async (t) => {
  let clock = NOW.getTime();
  const { call, login, db } = await start(t, { now: () => new Date(clock) });
  const admin = await login();
  const photo = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64');
  const ask = (o = {}) => call('POST', '/api/mirror', { current: photo, example: photo, consent: true, ...o });
  const ready = async () => !!(await call('GET', '/api/info')).data.mirror;

  assert.equal((await ask()).status, 503);
  assert.equal((await call('POST', '/api/worker/next', {})).status, 401);
  const { key } = (await admin('POST', '/mirror/key', {})).data;
  const gpu = (path, body = {}) => call('POST', `/api/worker/${path}`, body, { authorization: `Bearer ${key}` });
  await admin('PUT', '/mirror', { enabled: true, daily: 4 });
  assert.equal(await ready(), false);
  await gpu('next');
  assert.equal(await ready(), true);

  for (const bad of [{ consent: false }, { current: undefined }, { example: undefined }, { example: 'PHN2Zz4=' }])
    assert.equal((await ask(bad)).status, 400, JSON.stringify(bad));

  const { id } = (await ask()).data;
  const job = (await gpu('next')).data;
  assert.equal(job.id, id);
  assert.deepEqual([job.current, job.example], [photo, photo]);
  assert.deepEqual((await gpu('next')).data, {});
  await gpu(id, { images: [photo] });
  assert.deepEqual((await call('GET', `/api/mirror/${id}`)).data.images, [photo]);
  assert.equal((await call('DELETE', `/api/mirror/${id}`)).status, 200);
  assert.equal((await call('GET', `/api/mirror/${id}`)).status, 404);

  // Ajuste por texto sobre a opção escolhida.
  for (const bad of [{ request: ' ' }, { request: 'mais curto', result: 'x' }]) assert.equal((await ask({ example: undefined, result: photo, ...bad })).status, 400);
  const edit = (await ask({ example: undefined, result: photo, request: 'franja mais curta' })).data.id;
  assert.deepEqual((await gpu('next')).data, { id: edit, current: photo, result: photo, request: 'franja mais curta' });
  await gpu(edit, { error: 'Só dá para mudar o cabelo.' });
  assert.equal((await call('GET', `/api/mirror/${edit}`)).data.error, 'Só dá para mudar o cabelo.');

  // GPU que trava: o pedido volta para a fila e depois expira.
  const second = (await ask()).data.id;
  await gpu('next'); clock += 601_000;
  assert.equal((await gpu('next')).data.id, second);
  clock += 15 * 60_000;
  assert.equal((await call('GET', `/api/mirror/${second}`)).status, 404);
  assert.equal(await ready(), false);
  await gpu('next');
  assert.equal((await ask()).status, 200);
  assert.equal((await ask()).status, 429);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM settings').all()).includes(key));
});

test('espelho na Modal: acorda a GPU uma vez, sem enviar a foto, e avisa se ela falhar', async (t) => {
  let clock = NOW.getTime(), status = 200;
  const calls = [];
  const fetcher = async (url, o) => { calls.push({ url, ...o }); return new Response('{}', { status }); };
  const { call, login } = await start(t, { now: () => new Date(clock), fetcher, modal: { url: 'https://x.modal.run', key: 'wk', secret: 'ws' } });
  const admin = await login();
  const { key } = (await admin('POST', '/mirror/key', {})).data;
  const gpu = (path, body = {}) => call('POST', `/api/worker/${path}`, body, { authorization: `Bearer ${key}` });
  await admin('PUT', '/mirror', { enabled: true, daily: 20 });
  assert.ok((await call('GET', '/api/info')).data.mirror);
  const photo = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64');
  const ask = async () => (await call('POST', '/api/mirror', { current: photo, example: photo, consent: true })).data.id;
  const view = async (id) => (await call('GET', `/api/mirror/${id}`)).data;

  const a = await ask(); await ask();
  assert.equal((await view(a)).warming, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body, undefined);
  assert.equal(calls[0].headers['Modal-Key'], 'wk');
  for (let i = 0; i < 2; i++) await gpu((await gpu('next')).data.id, { images: [photo] });
  assert.equal((await view(a)).status, 'done');

  // GPU ocupada não é GPU ausente: quem espera na fila não recebe erro, e resultado atrasado ainda vale.
  const slow = await ask(), taken = (await gpu('next')).data.id;
  clock += 1000;
  const queued = await ask();
  clock += 598_500;
  assert.equal((await view(queued)).status, 'waiting');
  assert.equal((await view(queued)).warming, false);
  clock += 1000; // passou do prazo e voltou para a fila
  assert.equal((await view(slow)).status, 'waiting');
  await gpu(taken, { images: [photo] });
  assert.equal((await view(slow)).status, 'done');
  await gpu((await gpu('next')).data.id, { images: [photo] });
  assert.equal((await view(queued)).status, 'done');
  calls.length = 1;

  await ask(); assert.equal(calls.length, 1); // GPU ainda ligada
  await gpu((await gpu('next')).data.id, { images: [photo] });
  clock += 90_000;
  const lost = await ask(); assert.equal(calls.length, 2); // já tinha desligado
  clock += 601_000;
  assert.equal((await view(lost)).status, 'failed');
  status = 401;
  const refused = await ask();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await view(refused)).status, 'failed');
});

test('procedimentos combinados: tempo e preço pelo comprimento, e a cliente remarca sozinha', async (t) => {
  const { call, login } = await start(t);
  const admin = await login();
  const svc = (o) => admin('POST', '/services', { name: 'X', duration: 60, ...o });
  await svc({ name: 'Corte', duration: 45, price_cents: 8000, category: 'Cabelo' });
  await svc({ name: 'Coloração', duration: 90, price_cents: 15000, cost_cents: 3000, sized: true, return_days: 30 });
  const list = (await call('GET', '/api/info')).data.services, id = (n) => list.find((s) => s.name === n).id;
  assert.equal(list[3].cost_cents, undefined); // custo não vai para o site
  const services = [id('Corte'), id('Coloração')];
  const make = (o = {}) => call('POST', '/api/appointments', { ...booking(), service_id: undefined, services, size: 'Longo', ...o });
  assert.equal((await make({ size: '' })).status, 400);
  assert.equal((await make({ size: 'Gigante' })).status, 400);
  assert.equal((await make({ services: [services[0], services[0]] })).status, 400);
  const a = (await make()).data;
  assert.deepEqual([a.service, a.end, a.price_cents, a.size], ['Corte + Coloração', '2027-01-05T11:45', 8000 + 21000, 'Longo']);

  const free = async (q) => (await call('GET', `/api/availability?from=2027-01-05&days=1&${q}`)).data.days[0].slots.map((s) => s.time);
  assert.ok(!(await free(`services=${services}&size=Longo`)).includes('09:00'));
  assert.ok((await free(`booking=${a.token}`)).includes('09:00')); // o próprio horário não atrapalha
  const moved = (await call('POST', `/api/appointments/${a.token}/move`, { start: '2027-01-05T13:00' })).data;
  assert.deepEqual([moved.start, moved.end, moved.status], ['2027-01-05T13:00', '2027-01-05T15:45', 'scheduled']);
  assert.equal((await call('POST', `/api/appointments/${a.token}/move`, { start: '2027-01-09T13:00' })).status, 409);

  // O painel troca procedimentos, tempo e preço.
  const x = (await admin('GET', '/agenda?from=2027-01-05&to=2027-01-05')).data.appointments[0];
  assert.deepEqual(x.services, services);
  const y = (await admin('PATCH', `/appointments/${x.id}`, { services: [services[1]], size: 'Curto' })).data;
  assert.deepEqual([y.service, y.end, y.price_cents], ['Coloração', '2027-01-05T14:30', 15000]);
  const z = (await admin('PATCH', `/appointments/${x.id}`, { duration: 120, price_cents: 14000 })).data;
  assert.deepEqual([z.end, z.price_cents], ['2027-01-05T15:00', 14000]);
});

test('atende, recebe em partes, sugere retorno e fecha o caixa', async (t) => {
  let clock = NOW.getTime();
  const { login, db } = await start(t, { now: () => new Date(clock) });
  const admin = await login();
  await admin('PUT', '/pricing', { monthly_cents: 0, income_cents: 0, hours: 0, tax: 5, margin: 20, fees: { pix: 0, cash: 0, debit: 2, credit: 4.5 }, sizes: [] });
  await admin('PATCH', '/services/2', { name: 'Terapia', duration: 90, price_cents: 20000, cost_cents: 2500, return_days: 30 });
  const a = (await admin('POST', '/appointments', { ...booking(), service_id: undefined, services: [2], start: '2027-01-04T09:00' })).data;
  assert.ok((await admin('PATCH', `/appointments/${a.id}`, { started: true })).data.started);
  clock += 80 * 60_000;
  const finish = (o) => admin('POST', `/appointments/${a.id}/finish`, { price_cents: 18000, record: 'Máscara X, 20 min', ...o });
  assert.equal((await finish({ payments: [{ method: 'pix', amount_cents: 19000 }] })).status, 400); // passou do total: nada é salvo
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments').get().n, 0);
  assert.equal((await finish({ payments: [{ method: 'cheque', amount_cents: 1 }] })).status, 400);
  const r = (await finish({ payments: [{ method: 'credit', amount_cents: 10000 }] })).data;
  assert.deepEqual([r.appointment.status, r.appointment.paid_cents], ['done', 10000]);
  assert.deepEqual(r.next, { start: '2027-02-01T09:00', services: [2] }); // segunda-feira, mesma hora
  assert.equal((await finish({})).status, 409);
  assert.equal((await admin('PATCH', `/appointments/${a.id}`, { status: 'cancelled' })).status, 409);

  const caixa = async () => (await admin('GET', '/caixa?from=2027-01-04&to=2027-01-04')).data;
  let c = await caixa();
  assert.deepEqual([c.received, c.fees, c.cost, c.visits, c.open.length, c.services[0].total], [10000, 950, 2500, 1, 1, 18000]);
  await admin('POST', `/appointments/${a.id}/payments`, { method: 'cash', amount_cents: 8000 });
  assert.equal((await caixa()).open.length, 0);
  assert.equal((await admin('GET', '/clients')).data[0].spent_cents, 18000);
  // Excluir a cliente apaga a ficha, mas o dinheiro continua no caixa.
  await admin('DELETE', `/clients/${a.client_id}`);
  c = await caixa();
  assert.deepEqual([c.received, c.visits], [18000, 0]);
});

test('preço sugerido cobre custos, taxas e margem', async (t) => {
  const p = { monthly_cents: 300000, income_cents: 500000, hours: 160, tax: 6, margin: 20, fees: { pix: 0, cash: 0, debit: 2, credit: 4 }, sizes: [] };
  const s = { duration: 90, cost_cents: 3000 }; // 30 de material + 1h30 a R$ 50 = R$ 105
  assert.deepEqual(suggest(s, p), { base: 10500, min: 12000, ideal: 15000 });
  assert.equal(marginOf(15000, s, p), 20);
  const { login } = await start(t);
  const admin = await login();
  assert.equal((await admin('PUT', '/pricing', p)).status, 200);
  assert.equal((await admin('PUT', '/pricing', { ...p, margin: 80, tax: 20 })).status, 400);
  await admin('PATCH', '/services/1', { name: 'Avaliação', duration: 60, price_cents: 9990 });
  assert.equal((await admin('POST', '/services/adjust', { pct: 10 })).data.changed, 1);
  assert.equal((await admin('GET', '/services')).data.find((x) => x.id === 1).price_cents, 11000);
});

test('banco de versão anterior ganha as novidades sem perder horários', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'agenda-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, 'a.db');
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE services (id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', duration INTEGER NOT NULL, price_cents INTEGER, return_days INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE clients (id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT UNIQUE NOT NULL, notes TEXT NOT NULL DEFAULT '', created TEXT NOT NULL);
    CREATE TABLE appointments (id INTEGER PRIMARY KEY, token TEXT UNIQUE NOT NULL, client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE, service_id INTEGER NOT NULL REFERENCES services(id), booked_name TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'scheduled', origin TEXT NOT NULL DEFAULT 'online', note TEXT NOT NULL DEFAULT '', created TEXT NOT NULL);
    INSERT INTO services (name, duration) VALUES ('Corte', 45); INSERT INTO clients (name, phone, created) VALUES ('Ana', '35999990001', 'x');
    INSERT INTO appointments (token, client_id, service_id, booked_name, start, end, created) VALUES ('t', 1, 1, 'Ana', '2027-01-05T09:00', '2027-01-05T09:45', 'x');`);
  old.close();
  for (let i = 0; i < 2; i++) { // abrir de novo não duplica
    const db = openDb(path);
    assert.deepEqual(db.prepare('SELECT name, duration FROM appointment_items').all().map((x) => ({ ...x })), [{ name: 'Corte', duration: 45 }]);
    db.close();
  }
});

test('reconhece procedimentos do jeito que as pessoas escrevem', () => {
  const list = ['Corte feminino', 'Corte masculino', 'Escova', 'Escova progressiva', 'Coloração', 'Avaliação capilar'].map((name, i) => ({ id: i + 1, name }));
  const sizes = [{ name: 'Longo' }, { name: 'Muito longo' }];
  const f = (t) => { const r = findServices(t, list, sizes); return [r.services, r.maybe, r.size]; };
  assert.deepEqual(f('corte masculino'), [[2], [], '']);
  assert.deepEqual(f('quero cortar'), [[], [1, 2], '']);
  assert.deepEqual(f('escova progressiva, cabelo muito longo'), [[4], [], 'Muito longo']);
  assert.deepEqual(f('pintar e escova'), [[5, 3], [], '']);
  assert.deepEqual(f('uma avaliação'), [[6], [], '']);
  assert.deepEqual(f('tem estacionamento?'), [[], [], '']);
});

async function chatting(t) {
  const { call, login } = await start(t);
  const admin = await login();
  await admin('POST', '/services', { name: 'Corte feminino', duration: 45, price_cents: 9000 });
  await admin('POST', '/services', { name: 'Coloração', duration: 90, price_cents: 16000, sized: true });
  const talkers = () => {
    let state = {}; const tokens = [];
    return async (text, value = '') => {
      const r = await call('POST', '/api/chat', { text: value ? '' : text, value, state, tokens });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      state = r.data.state; if (r.data.booked) tokens.push(r.data.booked);
      return { ...r.data, all: r.data.messages.join('\n'), values: r.data.options.map((o) => o.value) };
    };
  };
  return { admin, call, say: talkers(), another: talkers };
}

test('atendente: marca, tira dúvida no meio, troca e cancela conversando', async (t) => {
  const { admin, say } = await chatting(t);
  let r = await say('Oi, boa tarde! Queria pintar o cabelo sexta às 14h');
  assert.match(r.all, /comprimento/);
  r = await say('quanto custa?');
  assert.match(r.all, /longo R\$\s224,00 \(2h\)/);
  assert.match(r.all, /comprimento/); // respondeu e voltou de onde parou
  r = await say('longo');
  assert.match(r.all, /sexta, 08\/01, às 14:00 está livre/i);
  r = await say('Ana Souza');
  assert.match(r.all, /Certo, Ana.*WhatsApp/);
  r = await say('é (35) 9999'); assert.match(r.all, /WhatsApp/);
  r = await say('35 99999-0001');
  assert.match(r.all, /Coloração, cabelo longo\nsexta, 08\/01, às 14:00\n2h, R\$\s224,00\nEm nome de Ana Souza/);
  assert.equal((await admin('GET', '/agenda?from=2027-01-08&to=2027-01-08')).data.appointments.length, 0); // nada antes de confirmar
  r = await say('sim, pode ser');
  assert.ok(r.booked);
  const [a] = (await admin('GET', '/agenda?from=2027-01-08&to=2027-01-08')).data.appointments;
  assert.deepEqual([a.name, a.phone, a.start, a.end, a.price_cents], ['Ana Souza', '35999990001', '2027-01-08T14:00', '2027-01-08T16:00', 22400]);

  r = await say('preciso remarcar para segunda de manhã');
  assert.match(r.all, /segunda, 11\/01/);
  r = await say('', r.values[0]);
  assert.match(r.all, /Confirma\?/);
  r = await say('confirmo');
  assert.match(r.all, /Trocado! Seu novo horário é segunda, 11\/01/);
  assert.match((await say('que horas é meu horário?')).all, /Coloração\nsegunda/);
  r = await say('quero cancelar');
  assert.match((await say('não')).all, /continua marcado/);
  await say('quero cancelar'); r = await say('sim');
  assert.match(r.all, /cancelado/);
});

test('atendente: horário ocupado, ambiguidade, expediente e perguntas ensinadas', async (t) => {
  const { admin, call, say, another } = await chatting(t);
  await admin('POST', '/appointments', { ...booking({ service_id: 1 }), start: '2027-01-05T14:00' });
  let r = await say('corte amanhã 14h');
  assert.match(r.all, /Às 14:00 não tenho/);
  assert.ok(r.values.filter((v) => v.startsWith('slot:2027-01-05')).length > 1);
  r = await another()('corte no sábado');
  assert.match(r.all, /Não tenho horário livre sábado/);
  assert.match((await another()('vocês abrem sábado?')).all, /Sábado, 09\/01: fechado/);
  assert.match((await another()('qual o horário de funcionamento')).all, /segunda a sexta: das 09:00 às 12:00 e das 13:00 às 18:00\nsábado a domingo: fechado/);
  assert.match((await another()('Oi')).all, /atendimento virtual/);
  assert.match((await another()('minha cabeça está ardendo muito e inchou')).all, /192/);
  assert.match((await another()('estou grávida, posso pintar?')).all, /não oriento por aqui/);

  const ask = 'Tem estacionamento? meu número é 35 99999-0001';
  assert.match((await another()(ask)).all, /Ainda não sei/);
  await another()(ask);
  const [q] = (await admin('GET', '/radar')).data.questions;
  assert.equal(q.times, 2); assert.ok(!q.text.includes('9999'));
  const bot = (await admin('GET', '/attendant')).data;
  await admin('PUT', '/attendant', { ...bot, faq: [{ phrases: ['Tem estacionamento?', 'Onde posso estacionar?'], answer: 'Sim, na rua ao lado.' }] });
  await admin('DELETE', `/questions/${q.id}`);
  assert.equal((await another()('vocês têm estacionamento')).all, 'Sim, na rua ao lado.');
  assert.match((await another()('quanto custa o corte?')).all, /Corte feminino: R\$\s90,00, 45 min/);

  // Estado adulterado não fura a agenda nem revela horário de outra pessoa.
  const bad = { mode: 'book', step: 'confirm', services: [4], start: '2027-01-05T14:00', name: 'X', phone: '35999990009' };
  assert.match((await call('POST', '/api/chat', { value: 'yes', state: bad })).data.messages[0], /acabou de ser ocupado/);
  const other = (await admin('GET', '/agenda?from=2027-01-05&to=2027-01-05')).data.appointments[0];
  assert.match((await call('POST', '/api/chat', { value: 'yes', state: { mode: 'cancel', step: 'confirm', target: 'x' } })).data.messages[0], /não encontrado/i);
  assert.equal(other.status, 'confirmed');
  await admin('PUT', '/attendant', { ...bot, enabled: false });
  assert.equal((await call('POST', '/api/chat', { text: 'oi' })).status, 404);
});

test('funciona dentro de um caminho de outro site', async (t) => {
  const { call } = await start(t, { basePath: '/agenda' });
  assert.equal((await call('GET', '/agenda/api/health')).data.ok, true);
  assert.equal((await call('GET', '/api/health')).data.ok, true); // checagem interna do Docker
  assert.match((await call('GET', '/agenda/admin')).data, /Painel da agenda/);
  assert.match((await call('GET', '/agenda')).data, /Agend/); // segue o redirecionamento para /agenda/
  assert.equal((await call('GET', '/agenda/..%2f..%2fpackage.json')).status, 404);
  const login = await call('POST', '/agenda/api/login', { email: 'a@b.co', password: PASS });
  assert.match(login.headers.get('set-cookie'), /Path=\/agenda\/; HttpOnly/);
});

test('limite por visitante atrás da Cloudflare, sem aceitar endereço forjado', async (t) => {
  const { call } = await start(t, { trustProxy: true });
  const tries = async (edge, visitor) => {
    let last;
    for (let i = 0; i < 11; i++) last = await call('POST', '/api/login', { email: 'a@b.co', password: 'x' }, { 'x-forwarded-for': `9.9.9.9, ${edge}`, 'cf-connecting-ip': visitor(i) });
    return last.status;
  };
  assert.equal(await tries('172.68.1.1', (i) => `200.1.1.${i}`), 401); // visitantes diferentes pela mesma Cloudflare
  assert.equal(await tries('172.68.1.1', () => '200.2.2.2'), 429);
  assert.equal(await tries('45.1.1.1', (i) => `200.3.3.${i}`), 429); // quem não é a Cloudflare não escolhe o endereço
});

/** Modelo de mentira: responde na ordem combinada e guarda o que recebeu. */
function fakeAI(...steps) {
  const seen = [];
  const create = async (params) => {
    seen.push(structuredClone(params));
    const step = steps.shift();
    if (!step) throw new Error('sem roteiro');
    if (step instanceof Error) throw step;
    const usage = { input_tokens: 1000, output_tokens: 100 };
    if (typeof step === 'string') return { stop_reason: 'end_turn', usage, content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: step }] };
    if (step.stop) return { stop_reason: step.stop, usage, content: [{ type: 'tool_use', id: 'z', name: 'deixar_recado', input: {} }] };
    return { stop_reason: 'tool_use', usage, content: step.map(([name, input], i) => ({ type: 'tool_use', id: `t${seen.length}${i}`, name, input })) };
  };
  return { seen, steps, ai: { model: 'claude-opus-5-6', create } };
}
const results = (params) => params.messages.at(-1).content.map((x) => x.content);

test('atendente com IA: consulta, prepara e só reserva quando a cliente confirma', async (t) => {
  const f = fakeAI(
    [['ver_horarios', { procedimentos: [1], comprimento: null, a_partir_de: '2027-01-05', dias: 3 }]],
    'Que bom te ver por aqui! Tenho amanhã de manhã, serve?',
    [['preparar_agendamento', { procedimentos: [1], comprimento: null, inicio: '2027-01-05T03:00', nome: 'Ana Souza' }]],
    [['preparar_agendamento', { procedimentos: [1], comprimento: null, inicio: '2027-01-05T09:00', nome: 'Ana Souza' }]],
    'Perfeito, Ana! Confere para mim?');
  const { call, login } = await start(t, { ai: f.ai });
  const admin = await login();
  let state = {}, chat;
  const say = async (text, value = '') => { const r = (await call('POST', '/api/chat', { text, value, state, chat })).data; state = r.state; chat = r.chat ?? chat; return r; };
  assert.equal((await call('GET', '/api/info')).data.ai, true);

  let r = await say('Oi! queria cuidar do cabelo, meu zap é 35 99999-0001');
  assert.deepEqual(r.messages, ['Que bom te ver por aqui! Tenho amanhã de manhã, serve?']);
  assert.ok(r.options.length > 0 && r.options.every((o) => o.value.startsWith('slot:')));
  assert.ok(!JSON.stringify(f.seen).includes('99999')); // o telefone não vai para a IA
  assert.match(f.seen[0].messages[0].content, /TEL1/);
  assert.match(results(f.seen[1])[0], /2027-01-05.*09:00/);

  r = await say('pode ser às 9, sou a Ana Souza');
  assert.match(results(f.seen[3])[0], /não está livre/); // horário inventado é recusado, e ela corrige
  assert.equal(r.messages[0], 'Perfeito, Ana! Confere para mim?');
  assert.match(r.messages[1], /Avaliação capilar\nterça, 05\/01, às 09:00[^]*Ana Souza/);
  assert.equal((await admin('GET', '/agenda?from=2027-01-05&to=2027-01-05')).data.appointments.length, 0);
  const calls = f.seen.length;
  r = await say('sim'); // a confirmação não depende da IA
  assert.equal(f.seen.length, calls);
  assert.ok(r.booked);
  assert.equal((await admin('GET', '/agenda?from=2027-01-05&to=2027-01-05')).data.appointments[0].phone, '35999990001');

  // Histórico só cresce, com o mesmo texto de sistema e as mesmas ferramentas.
  const [a, b] = [f.seen[1], f.seen[4]];
  assert.deepEqual([a.system, a.tools], [b.system, b.tools]);
  assert.deepEqual(b.messages.slice(0, a.messages.length), a.messages);
  const { usage } = (await admin('GET', '/attendant')).data;
  assert.equal(usage.messages, 2); assert.ok(usage.usd > 0);
});

test('atendente com IA: falha, recusa e limite do dia caem nas regras fixas; emergência nem passa por ela', async (t) => {
  const f = fakeAI(Object.assign(new Error('fora do ar'), { status: 500, headers: {} }), { stop: 'refusal' }, [['deixar_recado', { nome: 'Bia', recado: 'Quer saber se pode levar a filha' }]], 'Me passa seu WhatsApp?', [['deixar_recado', { nome: 'Bia', recado: 'Quer saber se pode levar a filha' }]], 'Prontinho!');
  const { call, login } = await start(t, { ai: f.ai });
  const admin = await login();
  const say = async (text, o = {}) => (await call('POST', '/api/chat', { text, state: {}, ...o })).data;
  for (let i = 0; i < 2; i++) assert.match((await say('quanto custa a avaliação?')).messages[0], /Avaliação capilar: valor a combinar/);
  assert.equal((await admin('GET', '/radar')).data.messages.length, 0); // ferramenta de resposta recusada não roda
  assert.match((await say('estou com falta de ar e a cabeça inchou')).messages[0], /192/);
  assert.equal(f.seen.length, 2);
  const one = await say('fala com a dona pra mim, sou a Bia');
  assert.match(results(f.seen[3])[0], /Falta o WhatsApp/);
  await say('35 98888-7777', { chat: one.chat, state: one.state });
  const [m] = (await admin('GET', '/radar')).data.messages;
  assert.deepEqual([m.name, m.phone], ['Bia', '35988887777']);
  const bot = (await admin('GET', '/attendant')).data;
  await admin('PUT', '/attendant', { ...bot, daily: 0 });
  assert.match((await say('quanto custa a avaliação?')).messages[0], /valor a combinar/);
  assert.equal(f.steps.length, 0);
});

test('comando de voz: propõe, só muda ao confirmar, ensina a atendente e cria orçamento com link', async (t) => {
  const f = fakeAI(
    [['buscar_cliente', { nome: 'ana' }]],
    [['marcar', { cliente_id: 1, nome: 'Ana', telefone: null, procedimentos: [1], comprimento: null, inicio: '2027-01-06T14:00', valor_centavos: 9000 }], ['ensinar', { fato: 'O salão aceita Pix e cartão.' }],
      ['orcamento', { cliente_id: null, nome: 'Bia Lima', telefone: 'TEL1', procedimentos: [2], comprimento: null, valor_centavos: 25000, validade_dias: 7, observacao: null }]],
    'Preparei os três.', 'Aceitamos sim!');
  const { call, login } = await start(t, { ai: f.ai });
  const admin = await login();
  await call('POST', '/api/appointments', booking());
  assert.equal((await call('POST', '/api/admin/command', { text: 'oi' })).status, 401);
  const r = (await admin('POST', '/command', { text: 'Marca a Ana quarta às 14h por 90, aprende que aceita pix e cartão, e orça terapia pra Bia Lima 35 98888-7777 por 250' })).data;
  assert.deepEqual(r.actions.map((a) => a.kind), ['book', 'teach', 'quote']);
  assert.ok(!JSON.stringify(f.seen).includes('98888') && !JSON.stringify(f.seen).includes('35999990001'));
  assert.equal((await admin('GET', '/clients')).data.length, 1); // nada mudou ainda
  const done = [];
  for (const a of r.actions) done.push((await admin('POST', '/command/run', { kind: a.kind, data: a.data })).data);
  const [x] = (await admin('GET', '/agenda?from=2027-01-06&to=2027-01-06')).data.appointments;
  assert.deepEqual([x.name, x.price_cents, x.status], ['Ana', 9000, 'confirmed']);
  assert.equal((await admin('POST', '/command/run', r.actions[0])).status, 409); // horário já ocupado

  // A atendente passa a saber.
  await call('POST', '/api/chat', { text: 'aceita cartão?', state: {} });
  assert.match(f.seen.at(-1).system[0].text, /O salão aceita Pix e cartão\./);

  // O link do orçamento garante o preço combinado, uma vez.
  const { token } = done[2].whatsapp;
  const q = (await call('GET', `/api/quotes/${token}`)).data;
  assert.deepEqual([q.name, q.service, q.price_cents, q.valid], ['Bia Lima', 'Terapia capilar', 25000, true]);
  assert.equal(q.phone, undefined);
  const book = (o) => call('POST', '/api/appointments', { name: 'Bia Lima', phone: '35988887777', consent: true, services: [2], size: '', quote: token, ...o });
  assert.equal((await book({ services: [1], start: '2027-01-07T09:00' })).status, 409);
  assert.equal((await book({ start: '2027-01-07T09:00' })).data.price_cents, 25000);
  assert.equal((await book({ start: '2027-01-08T09:00' })).status, 409);
});

test('comando de voz sem IA: entende pedidos diretos', async (t) => {
  const { call, login } = await start(t);
  const admin = await login();
  await call('POST', '/api/appointments', booking({ name: 'Ana Souza' }));
  const say = async (text) => (await admin('POST', '/command', { text })).data;
  let r = await say('Marca a Ana Souza sexta às 14h avaliação');
  assert.deepEqual([r.actions[0].kind, r.actions[0].data.start, r.actions[0].data.client_id], ['book', '2027-01-08T14:00', 1]);
  r = await say('Aprenda que aceitamos Pix');
  assert.deepEqual(r.actions[0].data, { fact: 'Aceitamos Pix' });
  r = await say('Faz um orçamento de terapia para Carla Dias 35 97777-6666');
  assert.deepEqual([r.actions[0].kind, r.actions[0].lines[0], r.actions[0].data.phone], ['quote', 'Carla Dias', '35977776666']);
  r = await say('Responde à Ana que pode trazer a filha');
  assert.equal(r.actions[0].data.text, 'Olá, Ana! Pode trazer a filha');
  assert.match((await say('blá blá')).reply, /Não entendi/);
});

/** Cloudflare de mentira: cada passo é a resposta de uma chamada. */
function fakeCF(...steps) {
  const seen = [];
  const fetcher = async (url, o) => {
    const body = JSON.parse(o.body); seen.push(body);
    const s = steps.shift();
    if (!s) throw new Error('sem roteiro');
    if (s.status) return new Response(JSON.stringify(s.body ?? {}), { status: s.status });
    const message = typeof s === 'string' ? { content: s } : { content: null, tool_calls: s.map(([name, args], i) => ({ id: `c${seen.length}${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) };
    return new Response(JSON.stringify({ choices: [{ finish_reason: typeof s === 'string' ? 'stop' : 'tool_calls', message }], usage: { prompt_tokens: 3000, completion_tokens: 100 } }));
  };
  return { seen, steps, ai: { model: 'gratis', make: cloudflare({ account: 'x', token: 'y', fetcher }) } };
}

test('IA gratuita: corrige formato, barra preço e horário inventados e usa o modelo reserva', async (t) => {
  const f = fakeCF(
    'A avaliação custa R$ 80,00 e tenho às 10h!', // inventou: volta para corrigir
    'A avaliação tem valor a combinar. Quer ver um horário?',
    { status: 503 }, // primeiro modelo cai, o reserva assume
    [['ver_horarios', { procedimentos: '[1]', a_partir_de: '2027-01-05', dias: '2', periodo: 'Manhã' }]], // formato torto, aceito
    'Tenho amanhã às 9h, pode ser?',
    'Prontinho, já marquei para você!', // mentiu: volta
    [['preparar_agendamento', { procedimentos: [1], inicio: '2027-01-05T09:00', nome: 'Ana' }]],
    'Confere para mim?');
  const { call, login } = await start(t, { ai: f.ai });
  const admin = await login();
  let state = {}, chat;
  const say = async (text) => { const r = (await call('POST', '/api/chat', { text, state, chat })).data; ({ state } = r); chat = r.chat ?? chat; return r; };
  assert.deepEqual((await say('quanto custa a avaliação?')).messages, ['A avaliação tem valor a combinar. Quer ver um horário?']);
  const shown = await say('tem amanhã de manhã?');
  assert.deepEqual(shown.messages, ['Tenho amanhã às 9h, pode ser?']);
  assert.ok(shown.options.length > 0 && shown.options.every((o) => o.value.slice(-5) < '12:00')); // botões respeitam o período pedido
  assert.notEqual(f.seen[2].model, f.seen[3].model);
  const r = await say('pode, sou a Ana, 35 99999-0001');
  assert.equal(r.messages[0], 'Confere para mim?');
  assert.equal(r.state.start, '2027-01-05T09:00');
  assert.equal(f.steps.length, 0);
  // Formato aceito por modelos abertos: sistema só no começo, sem tipos nulos, sem telefone.
  for (const b of f.seen) {
    assert.deepEqual(b.messages.map((m) => m.role === 'system'), b.messages.map((_, i) => i === 0));
    assert.ok(!/"null"|99999/.test(JSON.stringify([b.tools, b.messages])));
  }
  const bot = (await admin('GET', '/attendant')).data;
  assert.ok(bot.free && bot.usage.units > 100 && bot.usage.month_usd === 0);
});

test('IA gratuita: ao acabar a cota, para de chamar e segue pelas regras até renovar', async (t) => {
  const f = fakeCF({ status: 429, body: { errors: [{ code: 3036, message: 'You have used up your daily free allocation' }] } }, 'Oi! Como posso ajudar?');
  let now = NOW;
  const { call } = await start(t, { ai: f.ai, now: () => now });
  const say = async () => (await call('POST', '/api/chat', { text: 'quanto custa a avaliação?', state: {} })).data.messages[0];
  assert.match(await say(), /valor a combinar/);
  assert.match(await say(), /valor a combinar/);
  assert.equal(f.seen.length, 1);
  now = new Date('2027-01-05T00:01:00Z');
  assert.equal(await say(), 'Oi! Como posso ajudar?');
});

test('comando de voz: responde dúvida de cliente, muda preço e confirma horário', async (t) => {
  const f = fakeCF([['anotar_duvida', { pergunta: 'Tem estacionamento?' }]], 'Essa eu deixei anotada para a equipe!',
    [['ver_pendencias', {}]], 'Já anotei tudo!', // disse que fez sem fazer: volta
    [['ensinar', { fato: 'Há estacionamento na rua.', duvida_id: 1 }], ['mudar_preco', { procedimento_id: 1, valor_centavos: '15000' }], ['confirmar_horario', { atendimento_id: 1 }]], 'Preparei os três.');
  const { call, login } = await start(t, { ai: f.ai });
  const admin = await login();
  await call('POST', '/api/appointments', booking());
  await call('POST', '/api/chat', { text: 'tem estacionamento?', state: {} });
  const r = (await admin('POST', '/command', { text: 'responde a dúvida do estacionamento, tem na rua, muda a avaliação pra 150 e confirma a Ana' })).data;
  assert.deepEqual(r.actions.map((a) => a.kind), ['teach', 'price', 'confirm']);
  for (const a of r.actions) assert.equal((await admin('POST', '/command/run', { kind: a.kind, data: a.data })).status, 200);
  const radar = (await admin('GET', '/radar')).data;
  assert.equal(radar.questions.length, 0);
  assert.equal((await call('GET', '/api/info')).data.services[0].price_cents, 15000);
  assert.equal((await admin('GET', '/agenda?from=2027-01-05&to=2027-01-05')).data.appointments[0].status, 'confirmed');
});

function fakeGpu(steps) {
  const seen = [];
  const fetcher = async (url, o) => {
    const path = new URL(url).pathname, body = JSON.parse(o.body);
    seen.push({ path, body, headers: o.headers });
    if (path === '/ouvir') return Response.json({ texto: ' marca a Ana amanhã ' });
    if (path === '/falar') return Response.json({ audio: 'UklGRg==' });
    if (path === '/pronto') return Response.json({ ok: true });
    const step = steps.shift();
    if (!step) return new Response('caiu', { status: 500 });
    const message = typeof step === 'string' ? { content: step } : { content: '', tool_calls: step.map(([name, args], i) => ({ id: `c${i}`, function: { name, arguments: JSON.stringify(args) } })) };
    return Response.json({ choices: [{ message, finish_reason: 'stop' }] });
  };
  return { seen, fetcher, make: (o = {}) => createLocal({ url: 'https://gpu.exemplo/', key: 'k', secret: 's', fetcher, ...o }) };
}

test('voz na GPU: liga, ouve, pensa, fala e só muda a agenda com confirmação', async (t) => {
  const f = fakeGpu([
    [['marcar', { cliente_id: 77, nome: 'Ana', procedimentos: [1], inicio: '2027-01-05T14:00' }]], 'Confirmado! Ana marcada.',
    'Não há horário livre amanhã.', [['ver_horarios', { procedimentos: [1], a_partir_de: '2027-01-05' }]], 'Amanhã tem às 9:00.',
    [['bloquear', { inicio: '2027-01-06T14:00', fim: '2027-01-06T17:00', motivo: 'Médico' }]], 'Preparado.',
  ]);
  const { call, login, db } = await start(t, { gpu: f.make() });
  assert.equal((await call('POST', '/api/admin/live/hear', { audio: 'UklGRg==' })).status, 401);
  const admin = await login();
  assert.equal((await admin('GET', '/live')).data.on, true);
  assert.equal((await admin('POST', '/live/wake', {})).data.ready, false); // não segura a tela enquanto a placa liga
  await new Promise((ok) => { setTimeout(ok, 20); });
  assert.equal((await admin('POST', '/live/wake', {})).data.ready, true);
  assert.equal(f.seen[0].headers['Modal-Key'], 'k');
  assert.equal((await admin('POST', '/live/hear', { audio: 'não é wav' })).status, 400);
  assert.equal((await admin('POST', '/live/hear', { audio: `UklGR${'A'.repeat(900_000)}` })).data.text, 'marca a Ana amanhã');
  assert.match(f.seen.at(-1).body.palavras, /Avaliação capilar/);
  assert.equal((await admin('POST', '/live/speak', { text: 'Oi' })).data.audio, 'UklGRg==');

  db.prepare(`INSERT INTO clients (id, name, phone, created) VALUES (1, 'Ana Souza', '35988887777', '2027-01-01'), (77, 'Carla Dias', '35988880000', '2027-01-01')`).run();
  let r = (await admin('POST', '/command', { text: 'marca a Ana amanhã às duas', live: true })).data;
  assert.equal(r.actions[0].data.client_id, 1); // id errado do modelo não troca a cliente
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM appointments').get().n, 0);
  assert.match(JSON.stringify(f.seen.at(-2).body), /quarta 2027-01-06/); // o calendário vai pronto
  assert.match(JSON.stringify(f.seen.at(-1).body), /Na tela: Agendar; Ana Souza/);
  assert.match(r.reply, /^Agendar: Ana Souza, .*Confirma\?$/); // nunca diz que já fez
  assert.equal((await admin('POST', '/command/run', r.actions[0])).status, 200);
  assert.equal((await admin('POST', '/command', { text: 'tem horário livre amanhã?', live: true })).data.reply, 'Amanhã tem às 9:00.'); // palpite volta para consulta

  db.prepare(`INSERT INTO clients (name, phone, created) VALUES ('Ana Lima', '35988881111', '2027-01-01')`).run();
  r = await admin('POST', '/command/run', { kind: 'quote', data: { client_id: null, name: 'Ana', services: [1] } });
  assert.equal(r.status, 409); assert.match(r.data.error, /Ana Lima, Ana Souza/);

  await admin('POST', '/command', { text: 'bloqueia quarta das duas às cinco', live: true });
  r = (await admin('POST', '/command', { text: 'aprenda que aceitamos Pix', live: true })).data; // a GPU caiu: as regras assumem
  assert.equal(r.actions[0].kind, 'teach');
});

test('voz na GPU: aprende comandos, usa e esquece', async (t) => {
  const f = fakeGpu(['Certo.']);
  const { login } = await start(t, { gpu: f.make() }), admin = await login();
  let r = (await admin('POST', '/command', { text: 'Quando eu disser “modo Pix”, aprenda que aceitamos Pix' })).data;
  assert.deepEqual(r.actions[0].data, { phrase: 'modo Pix', action: 'aprenda que aceitamos Pix' });
  assert.equal((await admin('POST', '/command/run', r.actions[0])).data.done, 'Comando aprendido.');
  r = (await admin('POST', '/command', { text: 'Modo pix!' })).data; // sem IA, o comando vira o pedido completo
  assert.equal(r.actions[0].data.fact, 'Aceitamos Pix');
  await admin('POST', '/command', { text: 'modo pix', live: true });
  const sent = JSON.stringify(f.seen.at(-1).body.messages);
  assert.match(sent, /Faça agora: aprenda que aceitamos Pix/); assert.match(sent, /comandos_aprendidos/);
  const { learned } = (await admin('GET', '/attendant')).data;
  assert.equal(learned.length, 1);
  assert.equal((await admin('POST', '/command/run', { kind: 'unlearn', data: { phrase: 'MODO PIX' } })).data.done, 'Comando esquecido.');
  assert.equal((await admin('GET', '/attendant')).data.learned.length, 0);
});

test('voz na GPU: sem GPU fica escondida; se não ligar, avisa', async (t) => {
  const off = await (await start(t)).login();
  assert.equal((await off('GET', '/live')).data.on, false);
  assert.equal((await off('POST', '/live/wake', {})).status, 404);
  const gpu = fakeGpu([]).make({ fetcher: async () => new Response('', { status: 500 }) });
  const on = await (await start(t, { gpu })).login();
  await on('POST', '/live/wake', {}); await new Promise((ok) => { setTimeout(ok, 20); });
  const r = await on('POST', '/live/wake', {});
  assert.equal(r.status, 502); assert.match(r.data.error, /não ligou/);
});

test('voz: separa fala de silêncio, ignora estalos e reconhece o próprio eco', () => {
  const block = (v) => new Float32Array(1920).fill(v), said = [];
  let started = 0;
  const ear = createEar(() => { started++; }, (b) => said.push(b));
  const feed = (n, v, busy) => { for (let i = 0; i < n; i++) ear(block(v), busy); };
  feed(30, 0.003); feed(2, 0.2); feed(30, 0.003); assert.equal(started, 0); // estalo
  feed(25, 0.1); feed(25, 0.003); assert.equal(started, 1); assert.ok(said[0].length >= 45);
  feed(20, 0.02, true); assert.equal(started, 1); // eco baixo enquanto ela fala
  feed(110, 0.03); const before = said.length; feed(300, 0.03); assert.equal(said.length, before); assert.equal(started, before); // secador: solta logo e não dispara de novo
  feed(25, 0.15); feed(30, 0.03); assert.equal(said.length, before + 1); // e ainda ouve a voz por cima dele
  const wav = Buffer.from(toWav([block(0.5), block(0.5)], 48000), 'base64');
  assert.equal(wav.readUInt32LE(24), 16000); assert.equal(wav.length, 44 + 1280 * 2); assert.equal(wav.readInt16LE(44), 16383);
  assert.ok(isEcho('preparei a Ana amanhã', 'Preparei a Ana amanhã às duas. Confirma?')); assert.ok(!isEcho('sim', 'Confirma, sim?')); assert.ok(!isEcho('muda para sexta de manhã', 'Preparei a Ana amanhã. Confirma?'));
});

test('voz: divide a resposta em trechos curtos sem quebrar valores nem horas', () => {
  assert.deepEqual(pieces('Certo.'), ['Certo.']);
  const card = 'Agendar: Ana Souza, Avaliação capilar + Terapia capilar, 23/12 às 14:00, R$ 1.250,50. Confirma?', out = pieces(card);
  assert.equal(out.join(' '), card); assert.equal(out.at(-1), 'Confirma?');
  assert.ok(out.length >= 3 && out[0].length <= 60);
  assert.deepEqual(pieces('**\n\n- 9:00\n- 10:30'), ['- 9:00', '- 10:30']);
});

test('voz: reconhece sim e não ditos de vários jeitos, sem confundir com outro pedido', () => {
  for (const x of ['sim', 'Confirma.', 'sim, pode confirmar', 'Pode confirmar o agendamento', 'pode marcar', 'isso mesmo, obrigada', 'tá certo']) assert.ok(saysYes(x), x);
  for (const x of ['sim, mas muda para as três', 'confirma às 15', 'confirma o horário da Ana', 'pode fazer um orçamento', 'não pode', 'o agendamento', 'pode cancelar']) assert.ok(!saysYes(x), x);
  for (const x of ['não', 'não, deixa pra lá', 'descarta isso']) assert.ok(saysNo(x), x);
  for (const x of ['cancela a Ana', 'não, é às três', 'isso']) assert.ok(!saysNo(x), x);
});

test('voz na GPU: pedido que a IA diz ter feito sem fazer é refeito, ou ela conta a verdade', async (t) => {
  const f = fakeGpu(['Agendei!', 'Agendei sim!', [['ensinar', { fato: 'Aceitamos Pix.' }]], 'Certo.', 'Marquei!', 'Marquei!', 'Agendei!', 'Agendei!', 'Agendei!', 'Agendei!']);
  const { login } = await start(t, { gpu: f.make() }), admin = await login();
  let r = (await admin('POST', '/command', { text: 'fala para as clientes do Pix', live: true })).data;
  assert.equal(r.actions[0].kind, 'teach'); // a segunda tentativa, em conversa limpa, resolve
  r = (await admin('POST', '/command', { text: 'então confirma para mim aquele', live: true, pending: ['Agendar: Ana, 05/01 às 14:00'] })).data;
  assert.match(r.reply, /Diga só “confirma”/); assert.equal(r.actions.length, 0);
  assert.match(JSON.stringify(f.seen.at(-2).body), /ainda sem confirmar: Agendar: Ana/);
  r = (await admin('POST', '/command', { text: 'resolve aquilo lá', live: true })).data;
  assert.match(r.reply, /nada foi mudado/); assert.equal(f.seen.length, 10);
});

test('voz na GPU: se ela reinicia no meio, avisa e volta a ficar pronta', async (t) => {
  let down = false;
  const f = fakeGpu([]), gpu = f.make({ fetcher: async (u, o) => { if (down) throw new DOMException('demorou', 'TimeoutError'); return f.fetcher(u, o); } });
  const admin = await (await start(t, { gpu })).login(), audio = 'UklGRg==', settle = () => new Promise((ok) => { setTimeout(ok, 20); });
  assert.equal((await admin('POST', '/live/hear', { audio })).status, 200);
  down = true;
  const r = await admin('POST', '/live/hear', { audio });
  assert.equal(r.status, 503); assert.match(r.data.error, /reiniciando/);
  down = false;
  assert.equal((await admin('POST', '/live/wake', {})).data.ready, false); // não finge que está pronta
  await settle();
  assert.equal((await admin('POST', '/live/wake', {})).data.ready, true);
  assert.equal((await admin('POST', '/live/hear', { audio })).data.text, 'marca a Ana amanhã');
});

test('voz na GPU: o painel mostra a placa em uso e o último teste', async (t) => {
  let report = null;
  const f = fakeGpu([]), gpu = f.make({ fetcher: async () => Response.json({ ok: true, placa: 'NVIDIA B200', partida: 31, tempos: { cérebro: 30, fala: 12 }, na_placa: { cérebro: true, ouvido: true, fala: false } }) });
  const { call, login } = await start(t, { gpu, voiceReport: () => { if (!report) throw new Error('sem arquivo'); return report; } }), admin = await login();
  assert.deepEqual((await admin('GET', '/attendant')).data.voice, { last: null, test: null });
  await admin('POST', '/live/wake', {}); await new Promise((ok) => { setTimeout(ok, 20); });
  report = { passed: true, at: '2027-01-04T04:26:27Z', lines: ['ok    boca (0.0 s): 3.8 s de fala, na placa', 'ok    placa (0.0 s): NVIDIA B200', 'ok    cérebro inteiro na placa (0.0 s): 5.4 de 5.4 GB'] };
  const { voice } = (await admin('GET', '/attendant')).data;
  assert.deepEqual(voice.last, { at: '2027-01-04T08:00', card: 'NVIDIA B200', seconds: 31, parts: { cérebro: 30, fala: 12 }, on: { cérebro: true, ouvido: true, fala: false } });
  assert.deepEqual(voice.test, { passed: true, at: '2027-01-04T01:26', card: 'NVIDIA B200' });
  report = { passed: false, at: '2027-01-04T04:26:27Z', lines: ['ok    ouvido (1 s): oi', 'FALHA boca (2.0 s): no processador'] };
  const h = (await call('GET', '/api/health')).data;
  assert.equal(h.voice.test.reason, 'boca (2.0 s): no processador'); assert.equal(JSON.stringify(h).match(/"ok":true/g).length, 1); // atualizar.sh procura esse texto
});

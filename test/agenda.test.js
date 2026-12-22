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
import { daySlots } from '../server/schedule.js';
import { parseWhen, matches, resolveDate } from '../public/parse.js';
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

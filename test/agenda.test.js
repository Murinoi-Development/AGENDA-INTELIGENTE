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

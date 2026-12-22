import { readFile } from 'node:fs/promises';
import { basename, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newToken, sha, hashPassword, checkPassword } from './db.js';
import { daySlots } from './schedule.js';
import { ring } from './push.js';
import { createMirror } from './mirror.js';
import * as T from './time.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
};
// Origens usadas pelos apps Capacitor (Android e iOS).
const APP_ORIGINS = new Set(['https://localhost', 'capacitor://localhost']);
const SESSION_MS = 30 * 864e5;
const DUMMY_HASH = hashPassword('senha-inexistente');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };

const text = (v, max, label) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (label && !s) fail(400, `Preencha: ${label}.`);
  if (s.length > max) fail(400, `Texto longo demais${label ? ` em ${label}` : ''}.`);
  return s;
};
const int = (v, min, max, label) => {
  if (!Number.isInteger(v) || v < min || v > max) fail(400, `Valor inválido: ${label}.`);
  return v;
};
export function phoneBR(v) {
  let d = String(v ?? '').replace(/\D/g, '');
  if (d.length >= 12 && d.startsWith('55')) d = d.slice(2);
  if (!/^[1-9]\d{9,10}$/.test(d)) fail(400, 'Informe um telefone com DDD.');
  return d;
}

export function createApp(db, { trustProxy = false, now = () => new Date(), siteUrl = 'https://localhost', backup, fetcher, modal } = {}) {
  const get = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  const setting = (key) => JSON.parse(get('SELECT value FROM settings WHERE key = ?', key).value);
  const save = (key, value) => run('UPDATE settings SET value = ? WHERE key = ?', JSON.stringify(value), key);
  const localNow = () => T.localNow(now());
  const today = () => localNow().slice(0, 10);
  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };

  // ---------- limites por IP ----------
  const hits = new Map();
  function limit(ip, bucket, max, windowMs) {
    const t = Date.now();
    if (hits.size > 5000) for (const [k, h] of hits) if (h.until < t) hits.delete(k);
    const key = `${bucket}|${ip}`;
    let h = hits.get(key);
    if (!h || h.until < t) hits.set(key, (h = { n: 0, until: t + windowMs }));
    if (++h.n > max) fail(429, 'Muitas tentativas. Aguarde alguns minutos.');
  }

  // ---------- agenda ----------
  const service = (id, onlyActive) =>
    get(`SELECT * FROM services WHERE id = ?${onlyActive ? ' AND active = 1' : ''}`, Number(id) || 0)
    || fail(404, 'Serviço não encontrado.');

  function availability(svc, from, days) {
    const rules = setting('rules');
    const hours = setting('hours');
    const shortest = get('SELECT MIN(duration) AS m FROM services WHERE active = 1').m ?? svc.duration;
    const earliest = T.addMinutes(localNow(), rules.leadHours * 60);
    const last = T.addDays(today(), rules.horizonDays);
    const until = T.addDays(from, days);
    const busy = [
      ...all(`SELECT start, end FROM appointments WHERE status != 'cancelled' AND start < ? AND end > ?`, until, T.addDays(from, -1))
        .map((a) => ({ start: T.addMinutes(a.start, -rules.buffer), end: T.addMinutes(a.end, rules.buffer) })),
      ...all('SELECT start, end FROM blocks WHERE start < ? AND end > ?', until, from),
    ];
    const out = [];
    for (let i = 0; i < days; i++) {
      const date = T.addDays(from, i);
      if (date < earliest.slice(0, 10) || date > last) { out.push({ date, slots: [] }); continue; }
      const next = T.addDays(date, 1);
      const day = busy.filter((b) => b.start < next && b.end > date).map((b) => [
        b.start < date ? 0 : T.toMin(b.start.slice(11)),
        b.end >= next ? 1440 : T.toMin(b.end.slice(11)),
      ]);
      const minStart = date === earliest.slice(0, 10) ? T.toMin(earliest.slice(11)) : 0;
      out.push({ date, slots: daySlots({
        windows: hours[T.weekday(date)] ?? [], busy: day, duration: svc.duration, step: rules.step, minStart, shortest,
      }) });
    }
    return out;
  }

  function assertFree(start, end, ignoreId = 0) {
    if (get(`SELECT 1 FROM appointments WHERE status != 'cancelled' AND start < ? AND end > ? AND id != ?`, end, start, ignoreId))
      fail(409, 'Já existe um atendimento nesse horário.');
  }
  function clientFor(name, phone) {
    // Quem agenda pelo site nunca altera o cadastro de um telefone já existente.
    run('INSERT OR IGNORE INTO clients (name, phone, created) VALUES (?,?,?)', name, phone, localNow());
    return get('SELECT * FROM clients WHERE phone = ?', phone);
  }
  function insertAppointment({ svc, client, name, start, status, origin, note }) {
    const token = newToken();
    const r = run(`INSERT INTO appointments
      (token, client_id, service_id, booked_name, start, end, status, origin, note, created) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    token, client.id, svc.id, name, start, T.addMinutes(start, svc.duration), status, origin, note, localNow());
    return { id: Number(r.lastInsertRowid), token };
  }
  // ---------- avisos para a profissional ----------
  let notice = null;
  function notify(title, body) {
    notice = { title, body };
    const keys = setting('vapid');
    for (const { endpoint } of all('SELECT endpoint FROM push_subs')) {
      ring(endpoint, keys, siteUrl, fetcher)
        .then((alive) => { if (!alive) run('DELETE FROM push_subs WHERE endpoint = ?', endpoint); })
        .catch((e) => console.error('Aviso não entregue:', e.message));
    }
  }
  const when = (start) => `${start.slice(8, 10)}/${start.slice(5, 7)} às ${start.slice(11)}`;

  const byToken = (token) => withInstant(get(`SELECT a.token, a.start, a.end, a.status, a.booked_name AS name, s.name AS service
    FROM appointments a JOIN services s ON s.id = a.service_id WHERE a.token = ?`, token)
    || fail(404, 'Agendamento não encontrado.'));
  // `at` é o instante exato, usado pelos lembretes do app.
  const withInstant = (a) => ({ ...a, at: T.toUTC(a.start).toISOString() });

  // ---------- calendário (.ics) ----------
  function ics(events, name) {
    const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/([;,])/g, '\\$1').replace(/\r?\n/g, '\\n');
    const utc = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const fold = (line) => {
      const parts = []; let cur = '';
      for (const ch of line) {
        if (Buffer.byteLength(cur + ch) > 73) { parts.push(cur); cur = ''; }
        cur += ch;
      }
      return [...parts, cur].join('\r\n ');
    };
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Agenda Inteligente//PT', `X-WR-CALNAME:${esc(name)}`];
    for (const e of events) {
      lines.push('BEGIN:VEVENT', `UID:${sha(e.token).slice(0, 32)}@agenda`, `DTSTAMP:${utc(now())}`,
        `DTSTART:${utc(T.toUTC(e.start))}`, `DTEND:${utc(T.toUTC(e.end))}`, `SUMMARY:${esc(e.title)}`);
      if (e.place) lines.push(`LOCATION:${esc(e.place)}`);
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Lembrete', 'TRIGGER:-PT1H', 'END:VALARM', 'END:VEVENT');
    }
    return [...lines, 'END:VCALENDAR', ''].map(fold).join('\r\n');
  }

  // ---------- rotas ----------
  const routes = [];
  const route = (method, path, handler, admin = false, extra = {}) => routes.push({
    method, admin, handler, ...extra,
    re: new RegExp(`^${path.replace(/:(\w+)/g, '(?<$1>[\\w-]+)').replace('.ics', '\\.ics')}$`),
  });
  const adminRoute = (m, p, h) => route(m, `/api/admin${p}`, h, true);

  route('GET', '/api/health', () => ({ ok: true }));
  route('GET', '/api/info', () => ({
    business: setting('business'), today: today(), mirror: mirrorReady(), horizonDays: setting('rules').horizonDays,
    services: all('SELECT id, name, description, duration, price_cents FROM services WHERE active = 1 ORDER BY id'),
  }));
  route('GET', '/api/availability', ({ query, ip }) => {
    limit(ip, 'availability', 240, 6e5);
    const from = query.get('from') || today();
    if (!T.isDate(from)) fail(400, 'Data inválida.');
    const days = int(Number(query.get('days') || 14), 1, 60, 'dias');
    return { days: availability(service(query.get('service'), true), from, days) };
  });
  route('POST', '/api/appointments', ({ body, ip }) => {
    limit(ip, 'book', 12, 36e5);
    const name = text(body.name, 80, 'nome');
    const phone = phoneBR(body.phone);
    const note = text(body.note, 500);
    if (body.consent !== true) fail(400, 'É preciso autorizar o uso dos dados para agendar.');
    if (!T.isLocal(body.start)) fail(400, 'Horário inválido.');
    const token = tx(() => {
      const svc = service(body.service_id, true);
      const [date, time] = body.start.split('T');
      if (!availability(svc, date, 1)[0].slots.some((s) => s.time === time))
        fail(409, 'Esse horário acabou de ser ocupado. Escolha outro.');
      const client = clientFor(name, phone);
      const open = get(`SELECT COUNT(*) AS n FROM appointments WHERE client_id = ? AND start > ?
        AND status IN ('scheduled','confirmed')`, client.id, localNow()).n;
      if (open >= 3) fail(409, 'Limite de agendamentos em aberto atingido. Fale conosco para marcar mais.');
      return insertAppointment({ svc, client, name, start: body.start, status: 'scheduled', origin: 'online', note }).token;
    });
    const a = byToken(token);
    notify('Novo agendamento', `${a.name}, ${a.service}, ${when(a.start)}`);
    return a;
  });
  route('GET', '/api/appointments/:token', ({ params }) => byToken(params.token));
  route('POST', '/api/appointments/:token/cancel', ({ params }) => {
    const a = byToken(params.token);
    if (!['scheduled', 'confirmed'].includes(a.status) || a.start <= localNow())
      fail(409, 'Este agendamento não pode mais ser cancelado por aqui.');
    run(`UPDATE appointments SET status = 'cancelled' WHERE token = ?`, params.token);
    notify('Horário cancelado', `${a.name}, ${a.service}, ${when(a.start)}. A vaga abriu.`);
    return byToken(params.token);
  });
  route('GET', '/api/appointments/:token/evento.ics', ({ params }) => {
    const a = byToken(params.token);
    if (a.status === 'cancelled') fail(410, 'Agendamento cancelado.');
    const b = setting('business');
    return { ics: ics([{ ...a, title: `${a.service} · ${b.name}`, place: b.address }], b.name) };
  });
  route('POST', '/api/waitlist', ({ body, ip }) => {
    limit(ip, 'waitlist', 6, 36e5);
    if (body.consent !== true) fail(400, 'É preciso autorizar o uso dos dados.');
    run('INSERT INTO waitlist (name, phone, service_id, preference, created) VALUES (?,?,?,?,?)',
      text(body.name, 80, 'nome'), phoneBR(body.phone), service(body.service_id, true).id, text(body.preference, 120), localNow());
    notify('Lista de espera', `${text(body.name, 80)} quer uma vaga.`);
    return { ok: true };
  });

  // ---------- espelho de IA ----------
  const mirror = createMirror(() => now().getTime(), modal && (async () => {
    const r = await (fetcher ?? fetch)(modal.url, { method: 'POST', signal: AbortSignal.timeout(60_000),
      headers: { 'Modal-Key': modal.key, 'Modal-Secret': modal.secret } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  }));
  setInterval(mirror.sweep, 60_000).unref();
  const mirrorReady = () => { const m = setting('mirror'); return m.enabled && !!m.key && (!!modal || mirror.online()); };
  const PHOTO = { maxBody: 9_000_000 };
  const jpeg = (v) => (typeof v === 'string' && /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(v) ? v : fail(400, 'Envie uma foto em JPEG.'));

  route('POST', '/api/mirror', ({ body, ip }) => {
    if (!mirrorReady()) fail(503, 'O espelho está descansando agora. Tente mais tarde.');
    limit(ip, 'mirror', 30, 36e5);
    if (body.consent !== true) fail(400, 'É preciso autorizar o uso das fotos.');
    // Com `result`, é um ajuste por texto sobre a opção escolhida; sem ele, uma simulação nova.
    const request = body.result === undefined ? '' : text(body.request, 300);
    if (body.result !== undefined && request.length < 3) fail(400, 'Escreva o que você quer mudar no cabelo.');
    const photos = body.result === undefined ? { current: jpeg(body.current), example: jpeg(body.example) }
      : { current: jpeg(body.current), result: jpeg(body.result), request };
    if (mirror.usedToday(today()) >= setting('mirror').daily) fail(429, 'As simulações de hoje acabaram. Volte amanhã.');
    if (mirror.full()) fail(503, 'Muita gente no espelho agora. Tente em um minuto.');
    return { id: mirror.add(photos, today()) };
  }, false, PHOTO);
  route('GET', '/api/mirror/:id', ({ params }) => mirror.view(params.id) ?? fail(404, 'Essa simulação já foi apagada.'));
  route('DELETE', '/api/mirror/:id', ({ params }) => { mirror.remove(params.id); return { ok: true }; });

  // A GPU busca os pedidos aqui; ela nunca precisa ficar exposta na internet.
  route('POST', '/api/worker/next', () => (setting('mirror').enabled ? mirror.take() : {}), false, { worker: true });
  route('POST', '/api/worker/:id', ({ params, body }) => {
    mirror.finish(params.id, Array.isArray(body.images) && body.images.length ? { images: body.images.slice(0, 3).map(jpeg) } : { error: text(body.error, 200) || 'Não deu para simular com essa foto.' });
    return { ok: true };
  }, false, { worker: true, ...PHOTO });

  const mirrorStatus = () => { const m = setting('mirror'); return { enabled: m.enabled, daily: m.daily, hasKey: !!m.key, online: mirror.online(), onDemand: !!modal, used: mirror.usedToday(today()) }; };
  adminRoute('GET', '/mirror', mirrorStatus);
  adminRoute('PUT', '/mirror', ({ body }) => {
    save('mirror', { ...setting('mirror'), enabled: body.enabled === true, daily: int(body.daily, 1, 5000, 'limite por dia') });
    return mirrorStatus();
  });
  adminRoute('POST', '/mirror/key', () => { const key = newToken(); save('mirror', { ...setting('mirror'), key: sha(key) }); return { key }; });

  // Assinatura para Google Agenda / Calendário da Apple.
  route('GET', '/calendario/:token.ics', ({ params }) => {
    if (sha(params.token) !== sha(setting('feed'))) fail(404, 'Calendário não encontrado.');
    const list = all(`SELECT a.token, a.start, a.end, c.name, s.name AS service FROM appointments a
      JOIN clients c ON c.id = a.client_id JOIN services s ON s.id = a.service_id
      WHERE a.status != 'cancelled' AND a.start >= ?`, T.addDays(today(), -30));
    return { ics: ics(list.map((a) => ({ ...a, title: `${a.name} · ${a.service}` })), `Agenda ${setting('business').name}`) };
  });

  const cookie = (value, maxAge, secure) =>
    `sid=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  route('POST', '/api/login', ({ body, ip, isApp, secure, res }) => {
    limit(ip, 'login', 10, 9e5);
    const admin = get('SELECT * FROM admins WHERE email = ?', text(body.email, 200).toLowerCase());
    const ok = checkPassword(text(body.password, 200), admin?.password ?? DUMMY_HASH);
    if (!admin || !ok) fail(401, 'E-mail ou senha incorretos.');
    const token = newToken();
    run('DELETE FROM sessions WHERE expires < ?', Date.now());
    run('INSERT INTO sessions VALUES (?,?,?)', sha(token), admin.id, Date.now() + SESSION_MS);
    if (isApp) return { ok: true, token }; // no app, a sessão viaja no cabeçalho Authorization
    res.setHeader('Set-Cookie', cookie(token, SESSION_MS / 1000, secure));
    return { ok: true };
  });
  adminRoute('POST', '/logout', ({ session, secure, res }) => {
    run('DELETE FROM sessions WHERE hash = ?', session.hash);
    res.setHeader('Set-Cookie', cookie('', 0, secure));
    return { ok: true };
  });
  adminRoute('POST', '/password', ({ session, body, ip }) => {
    limit(ip, 'password', 10, 9e5);
    const admin = get('SELECT * FROM admins WHERE id = ?', session.admin_id);
    if (!checkPassword(text(body.current, 200), admin.password)) fail(400, 'Senha atual incorreta.');
    const next = text(body.next, 200);
    if (next.length < 10) fail(400, 'A nova senha precisa ter ao menos 10 caracteres.');
    run('UPDATE admins SET password = ? WHERE id = ?', hashPassword(next), admin.id);
    run('DELETE FROM sessions WHERE admin_id = ? AND hash != ?', admin.id, session.hash);
    return { ok: true };
  });

  adminRoute('GET', '/push', () => ({ key: setting('vapid').public }));
  adminRoute('POST', '/push', ({ body }) => {
    const endpoint = text(body.endpoint, 1000, 'endereço do aviso');
    if (!URL.canParse(endpoint) || new URL(endpoint).protocol !== 'https:') fail(400, 'Endereço de aviso inválido.');
    if (body.remove === true) run('DELETE FROM push_subs WHERE endpoint = ?', endpoint);
    else run('INSERT OR IGNORE INTO push_subs VALUES (?)', endpoint);
    return { ok: true };
  });
  adminRoute('GET', '/notice', () => notice ?? { title: 'Agenda', body: 'Há novidades na sua agenda.' });
  adminRoute('GET', '/backup', () => (backup ? { file: backup() } : fail(404, 'Cópia indisponível.')));

  const APPT = `SELECT a.id, a.token, a.start, a.end, a.status, a.origin, a.note, a.booked_name, a.client_id, a.service_id,
    c.name, c.phone, s.name AS service FROM appointments a
    JOIN clients c ON c.id = a.client_id JOIN services s ON s.id = a.service_id`;
  adminRoute('GET', '/agenda', ({ query }) => {
    const from = query.get('from'), to = query.get('to');
    if (!T.isDate(from) || !T.isDate(to)) fail(400, 'Período inválido.');
    const end = T.addDays(to, 1);
    return {
      now: localNow(),
      lastId: get('SELECT COALESCE(MAX(id), 0) AS id FROM appointments').id,
      waiting: get('SELECT COUNT(*) AS n FROM waitlist').n,
      hours: setting('hours'),
      appointments: all(`${APPT} WHERE a.start < ? AND a.end > ? AND a.status != 'cancelled' ORDER BY a.start`, end, from),
      blocks: all('SELECT * FROM blocks WHERE start < ? AND end > ? ORDER BY start', end, from),
    };
  });
  adminRoute('POST', '/appointments', ({ body }) => {
    if (!T.isLocal(body.start)) fail(400, 'Informe data e hora.');
    const name = text(body.name, 80, 'nome');
    const phone = phoneBR(body.phone);
    const note = text(body.note, 500);
    return tx(() => {
      const svc = service(body.service_id);
      assertFree(body.start, T.addMinutes(body.start, svc.duration));
      const { id } = insertAppointment({ svc, client: clientFor(name, phone), name, start: body.start, status: 'confirmed', origin: 'painel', note });
      return get(`${APPT} WHERE a.id = ?`, id);
    });
  });
  adminRoute('PATCH', '/appointments/:id', ({ params, body }) => tx(() => {
    const a = get('SELECT * FROM appointments WHERE id = ?', params.id) || fail(404, 'Atendimento não encontrado.');
    const status = body.status ?? a.status;
    if (!['scheduled', 'confirmed', 'done', 'no_show', 'cancelled'].includes(status)) fail(400, 'Situação inválida.');
    const start = body.start ?? a.start;
    if (!T.isLocal(start)) fail(400, 'Horário inválido.');
    const length = Date.parse(`${a.end}:00Z`) - Date.parse(`${a.start}:00Z`);
    const end = T.addMinutes(start, length / 60000);
    if (status !== 'cancelled') assertFree(start, end, a.id);
    run('UPDATE appointments SET status = ?, start = ?, end = ?, note = ? WHERE id = ?',
      status, start, end, body.note === undefined ? a.note : text(body.note, 500), a.id);
    return get(`${APPT} WHERE a.id = ?`, a.id);
  }));

  adminRoute('GET', '/clients', () => all(`SELECT c.*,
      (SELECT MAX(start) FROM appointments WHERE client_id = c.id AND status = 'done') AS last_visit,
      (SELECT MIN(start) FROM appointments WHERE client_id = c.id AND status IN ('scheduled','confirmed') AND start >= ?) AS next_visit,
      (SELECT COUNT(*) FROM appointments WHERE client_id = c.id AND status = 'done') AS visits,
      (SELECT COUNT(*) FROM appointments WHERE client_id = c.id AND status = 'no_show') AS no_shows
    FROM clients c ORDER BY c.name COLLATE NOCASE`, localNow()));
  adminRoute('GET', '/clients/:id/history', ({ params }) => all(`${APPT} WHERE a.client_id = ? ORDER BY a.start DESC LIMIT 50`, params.id));
  adminRoute('PATCH', '/clients/:id', ({ params, body }) => {
    const phone = phoneBR(body.phone);
    if (get('SELECT 1 FROM clients WHERE phone = ? AND id != ?', phone, params.id)) fail(409, 'Outro cliente já usa esse telefone.');
    const r = run('UPDATE clients SET name = ?, phone = ?, notes = ? WHERE id = ?',
      text(body.name, 80, 'nome'), phone, text(body.notes, 5000), params.id);
    if (!r.changes) fail(404, 'Cliente não encontrado.');
    return { ok: true };
  });
  // Exclusão a pedido do titular (LGPD): remove cadastro, histórico e lista de espera.
  adminRoute('DELETE', '/clients/:id', ({ params }) => tx(() => {
    const c = get('SELECT * FROM clients WHERE id = ?', params.id) || fail(404, 'Cliente não encontrado.');
    run('DELETE FROM waitlist WHERE phone = ?', c.phone);
    run('DELETE FROM clients WHERE id = ?', c.id);
    return { ok: true };
  }));

  adminRoute('GET', '/radar', () => ({
    // Quem já passou (ou está a 7 dias) da data ideal de retorno e não tem nada marcado.
    returns: all(`SELECT c.id, c.name, c.phone, s.name AS service, MAX(a.start) AS last_visit,
        date(a.start, '+' || s.return_days || ' days') AS due
      FROM appointments a JOIN clients c ON c.id = a.client_id JOIN services s ON s.id = a.service_id
      WHERE a.status = 'done' AND NOT EXISTS (SELECT 1 FROM appointments f WHERE f.client_id = c.id
        AND f.status IN ('scheduled','confirmed') AND f.start >= ?)
      GROUP BY c.id HAVING s.return_days > 0 AND due <= ? ORDER BY due`, localNow(), T.addDays(today(), 7)),
    pending: all(`${APPT} WHERE a.status = 'scheduled' AND a.start >= ? ORDER BY a.start`, localNow()),
    waitlist: all('SELECT w.*, s.name AS service FROM waitlist w JOIN services s ON s.id = w.service_id ORDER BY w.id'),
  }));
  adminRoute('DELETE', '/waitlist/:id', ({ params }) => { run('DELETE FROM waitlist WHERE id = ?', params.id); return { ok: true }; });

  adminRoute('POST', '/blocks', ({ body }) => {
    if (!T.isLocal(body.start) || !T.isLocal(body.end) || body.end <= body.start) fail(400, 'Confira início e fim do bloqueio.');
    run('INSERT INTO blocks (start, end, reason) VALUES (?,?,?)', body.start, body.end, text(body.reason, 120));
    return { ok: true };
  });
  adminRoute('DELETE', '/blocks/:id', ({ params }) => { run('DELETE FROM blocks WHERE id = ?', params.id); return { ok: true }; });

  const serviceFields = (b) => [
    text(b.name, 80, 'nome do serviço'), text(b.description, 300), int(b.duration, 5, 600, 'duração'),
    b.price_cents == null ? null : int(b.price_cents, 0, 1e8, 'preço'), int(b.return_days ?? 0, 0, 730, 'retorno'), b.active === false ? 0 : 1,
  ];
  adminRoute('GET', '/services', () => all('SELECT * FROM services ORDER BY active DESC, id'));
  adminRoute('POST', '/services', ({ body }) => {
    run('INSERT INTO services (name, description, duration, price_cents, return_days, active) VALUES (?,?,?,?,?,?)', ...serviceFields(body));
    return { ok: true };
  });
  adminRoute('PATCH', '/services/:id', ({ params, body }) => {
    const r = run('UPDATE services SET name=?, description=?, duration=?, price_cents=?, return_days=?, active=? WHERE id=?', ...serviceFields(body), params.id);
    if (!r.changes) fail(404, 'Serviço não encontrado.');
    return { ok: true };
  });

  adminRoute('GET', '/settings', () => ({
    business: setting('business'), hours: setting('hours'), rules: setting('rules'), feed: `/calendario/${setting('feed')}.ics`,
  }));
  adminRoute('PUT', '/settings', ({ body }) => {
    const b = body.business ?? {}, r = body.rules ?? {}, hours = {};
    for (let d = 0; d < 7; d++) {
      const windows = body.hours?.[d];
      if (!Array.isArray(windows) || windows.length > 4) fail(400, 'Horários inválidos.');
      let last = '';
      for (const w of windows) {
        if (!Array.isArray(w) || !T.isTime(w[0]) || !T.isTime(w[1]) || w[1] <= w[0] || w[0] < last) fail(400, 'Confira os horários de atendimento.');
        last = w[1];
      }
      hours[d] = windows.map((w) => [w[0], w[1]]);
    }
    const business = {
      name: text(b.name, 80, 'nome'), tagline: text(b.tagline, 120), phone: b.phone ? phoneBR(b.phone) : '',
      address: text(b.address, 200), instagram: text(b.instagram, 60).replace(/^@/, ''),
    };
    const rules = {
      step: int(r.step, 5, 120, 'intervalo'), buffer: int(r.buffer, 0, 120, 'pausa'),
      leadHours: int(r.leadHours, 0, 168, 'antecedência'), horizonDays: int(r.horizonDays, 1, 365, 'agenda aberta'),
    };
    tx(() => { save('business', business); save('hours', hours); save('rules', rules); });
    return { ok: true };
  });
  adminRoute('POST', '/feed/rotate', () => { save('feed', newToken()); return { feed: `/calendario/${setting('feed')}.ics` }; });

  // ---------- HTTP ----------
  async function readJson(req, max = 50_000) {
    if (!/^application\/json\b/.test(req.headers['content-type'] || '')) fail(415, 'Envie JSON.');
    const chunks = []; let size = 0;
    for await (const c of req) { if ((size += c.length) > max) fail(413, 'Conteúdo grande demais.'); chunks.push(c); }
    let v;
    try { v = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { fail(400, 'JSON inválido.'); }
    return v && typeof v === 'object' && !Array.isArray(v) ? v : fail(400, 'JSON inválido.');
  }

  async function serveStatic(path, req, res) {
    if (path === '/') path = '/index.html';
    if (path === '/admin') path = '/admin.html';
    const file = normalize(join(PUBLIC, path));
    if (!file.startsWith(PUBLIC + sep)) fail(404, 'Página não encontrada.');
    const data = await readFile(file).catch(() => fail(404, 'Página não encontrada.'));
    const etag = `"${sha(data).slice(0, 20)}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', path.startsWith('/fonts/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    if (req.headers['if-none-match'] === etag) { res.writeHead(304).end(); return; }
    res.setHeader('Content-Type', MIME[extname(file)] || 'application/octet-stream');
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  return async function handler(req, res) {
    try {
      const secure = trustProxy ? req.headers['x-forwarded-proto'] === 'https' : !!req.socket.encrypted;
      // Com proxy confiável, o último endereço é o que ele próprio acrescentou.
      const ip = (trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress;
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy',
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
      if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');

      const isApp = APP_ORIGINS.has(req.headers.origin);
      if (isApp) {
        res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
        res.setHeader('Vary', 'Origin');
        if (req.method === 'OPTIONS') {
          res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE',
            'Access-Control-Allow-Headers': 'content-type,authorization', 'Access-Control-Max-Age': '86400' }).end();
          return;
        }
      }

      const url = new URL(req.url, 'http://local');
      if (!/^\/(api|calendario)\//.test(url.pathname)) {
        if (req.method !== 'GET' && req.method !== 'HEAD') fail(405, 'Método não permitido.');
        let path;
        try { path = decodeURIComponent(url.pathname); } catch { fail(400, 'Endereço inválido.'); }
        if (path.includes('\0')) fail(400, 'Endereço inválido.');
        return await serveStatic(path, req, res);
      }

      res.setHeader('Cache-Control', 'no-store');
      let match;
      const r = routes.find((x) => x.method === req.method && (match = x.re.exec(url.pathname))) || fail(404, 'Rota não encontrada.');
      let session;
      if (r.admin) {
        const token = req.headers.authorization?.replace(/^Bearer /, '')
          || /(?:^|;\s*)sid=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
        session = token && get('SELECT * FROM sessions WHERE hash = ? AND expires > ?', sha(token), Date.now());
        if (!session) fail(401, 'Entre para continuar.');
      }
      if (r.worker) {
        const key = setting('mirror').key;
        if (!key || sha(req.headers.authorization?.replace(/^Bearer /, '') || '') !== key) fail(401, 'Chave da GPU inválida.');
      }
      const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readJson(req, r.maxBody) : {};
      const out = r.handler({ params: match.groups ?? {}, query: url.searchParams, body, session, ip, isApp, secure, res });
      if (out.file) {
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${basename(out.file)}"`);
        res.end(await readFile(out.file));
      } else if (out.ics) {
        res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
        res.end(out.ics);
      } else {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(out));
      }
    } catch (e) {
      if (!e.status) console.error(e);
      if (res.headersSent) return res.destroy();
      res.writeHead(e.status || 500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.status ? e.message : 'Algo deu errado. Tente de novo.' }));
    }
  };
}

import { readFile } from 'node:fs/promises';
import { BlockList, isIP } from 'node:net';
import { basename, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newToken, sha, hashPassword, checkPassword } from './db.js';
import { daySlots } from './schedule.js';
import { ring } from './push.js';
import { createMirror } from './mirror.js';
import { talk } from './atendente.js';
import { converse } from './conversa.js';
import { command, plainKey } from './comando.js';
import { createBrain } from './ia.js';
import { CLIENTS, DAILY } from './gratis.js';
import { norm } from '../public/parse.js';
import { METHODS, quote } from '../public/pricing.js';
import * as T from './time.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
};
// Origens usadas pelos apps Capacitor (Android e iOS).
const APP_ORIGINS = new Set(['https://localhost', 'capacitor://localhost']);
// Faixas publicadas em cloudflare.com/ips. Só elas podem dizer qual é o endereço real da visitante.
const CLOUDFLARE = new BlockList();
for (const range of ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20',
  '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32']) {
  const [net, bits] = range.split('/');
  CLOUDFLARE.addSubnet(net, +bits, net.includes(':') ? 'ipv6' : 'ipv4');
}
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

export function createApp(db, { trustProxy = false, now = () => new Date(), siteUrl = 'https://localhost', basePath = '', backup, fetcher, modal, ai, gpu, voiceReport } = {}) {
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

  /** Procedimentos pedidos, somados. `body.service_id` atende apps instalados antes dos combos. */
  function plan(body, { online = false } = {}) {
    const ids = body.services ?? [body.service_id];
    if (!Array.isArray(ids) || !ids.length || ids.length > 8 || new Set(ids).size !== ids.length) fail(400, 'Escolha os procedimentos.');
    const list = ids.map((id) => service(id, online));
    const sizes = setting('pricing').sizes;
    const size = list.some((s) => s.sized) && sizes.length ? sizes.find((s) => s.name === body.size) : undefined;
    if (body.size && !size && list.some((s) => s.sized)) fail(400, 'Comprimento do cabelo não encontrado.');
    if (online && !size && sizes.length && body.services && list.some((s) => s.sized)) fail(400, 'Escolha o comprimento do cabelo.');
    const total = quote(list, size);
    if (total.duration > 720) fail(400, 'Esses procedimentos passam de 12 horas. Divida em dois horários.');
    return { ...total, size: size?.name ?? '' };
  }
  const fromQuery = (query) => ({ services: (query.get('services') ?? query.get('service') ?? '').split(',').map(Number), size: query.get('size') ?? '' });

  /** `desk` é a visão do painel: sem antecedência mínima nem limite de dias. `ignoreId` libera o próprio horário ao remarcar. */
  function availability(duration, from, days, { ignoreId = 0, desk = false } = {}) {
    const rules = setting('rules');
    const hours = setting('hours');
    const shortest = get('SELECT MIN(duration) AS m FROM services WHERE active = 1').m ?? duration;
    const earliest = T.addMinutes(localNow(), desk ? 0 : rules.leadHours * 60);
    const last = T.addDays(today(), desk ? 800 : rules.horizonDays);
    const until = T.addDays(from, days);
    const busy = [
      ...all(`SELECT start, end FROM appointments WHERE status != 'cancelled' AND start < ? AND end > ? AND id != ?`, until, T.addDays(from, -1), ignoreId)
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
        windows: hours[T.weekday(date)] ?? [], busy: day, duration, step: rules.step, minStart, shortest,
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
  function saveItems(id, items) {
    run('DELETE FROM appointment_items WHERE appointment_id = ?', id);
    for (const i of items) run('INSERT INTO appointment_items (appointment_id, service_id, name, duration, price_cents, cost_cents) VALUES (?,?,?,?,?,?)',
      id, i.service_id, i.name, i.duration, i.price_cents, i.cost_cents);
  }
  function insertAppointment({ job, client, name, start, status, origin, note }) {
    const token = newToken();
    const r = run(`INSERT INTO appointments
      (token, client_id, service_id, booked_name, start, end, status, origin, note, created, size, price_cents) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    token, client.id, job.items[0].service_id, name, start, T.addMinutes(start, job.duration), status, origin, note, localNow(), job.size, job.price_cents);
    saveItems(Number(r.lastInsertRowid), job.items);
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

  const LABEL = `(SELECT group_concat(name, ' + ' ORDER BY id) FROM appointment_items WHERE appointment_id = a.id)`;
  const byToken = (token) => withInstant(get(`SELECT a.token, a.start, a.end, a.status, a.booked_name AS name, a.size, a.price_cents, ${LABEL} AS service
    FROM appointments a WHERE a.token = ?`, token)
    || fail(404, 'Agendamento não encontrado.'));
  const minutes = (a) => (Date.parse(`${a.end}:00Z`) - Date.parse(`${a.start}:00Z`)) / 60000;
  /** Atendimento que a própria cliente ainda pode remarcar. */
  function movable(token) {
    const a = get('SELECT * FROM appointments WHERE token = ?', token) || fail(404, 'Agendamento não encontrado.');
    if (!['scheduled', 'confirmed'].includes(a.status) || a.started || a.start <= localNow())
      fail(409, 'Este agendamento não pode mais ser alterado por aqui.');
    return a;
  }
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
  const adminRoute = (m, p, h, extra) => route(m, `/api/admin${p}`, h, true, extra);

  // `version` mostra qual commit está no ar; `busy`, se há simulação em andamento.
  route('GET', '/api/health', () => ({ ok: true, version: process.env.VERSAO || null, busy: mirror.busy(), ...(gpu && { voice: voiceStatus() }) }));
  const publicInfo = () => ({
    business: setting('business'), today: today(), mirror: mirrorReady(), horizonDays: setting('rules').horizonDays, attendant: attendantName(), ai: !!ai,
    sizes: setting('pricing').sizes,
    services: all('SELECT id, name, description, category, duration, price_cents, sized FROM services WHERE active = 1 ORDER BY id'),
  });
  const attendantName = () => { const a = setting('attendant'); return a.enabled ? a.name : null; };
  route('GET', '/api/info', publicInfo);
  route('GET', '/api/availability', ({ query, ip }) => {
    limit(ip, 'availability', 240, 6e5);
    const from = query.get('from') || today();
    if (!T.isDate(from)) fail(400, 'Data inválida.');
    const days = int(Number(query.get('days') || 14), 1, 60, 'dias');
    if (query.get('booking')) {
      const a = movable(query.get('booking'));
      return { days: availability(minutes(a), from, days, { ignoreId: a.id }) };
    }
    return { days: availability(plan(fromQuery(query), { online: true }).duration, from, days) };
  });
  function quoteByToken(token) {
    const q = get('SELECT q.*, c.name FROM quotes q JOIN clients c ON c.id = q.client_id WHERE q.token = ?', token) || fail(404, 'Orçamento não encontrado.');
    const services = JSON.parse(q.services), list = services.map((id) => get('SELECT * FROM services WHERE id = ?', id));
    const size = setting('pricing').sizes.find((z) => z.name === q.size);
    return { name: q.name, services, size: q.size, service: list.map((x) => x.name).join(' + '), duration: quote(list, size).duration, price_cents: q.price_cents, note: q.note, valid_until: q.valid_until,
      valid: !q.used && q.valid_until >= today() && list.every((x) => x.active) };
  }
  route('GET', '/api/quotes/:token', ({ params }) => quoteByToken(params.token));
  // As três ações abaixo servem ao site, aos apps e ao atendente virtual.
  function bookOnline(body, ip) {
    limit(ip, 'book', 12, 36e5);
    const name = text(body.name, 80, 'nome');
    const phone = phoneBR(body.phone);
    const note = text(body.note, 500);
    if (body.consent !== true) fail(400, 'É preciso autorizar o uso dos dados para agendar.');
    if (!T.isLocal(body.start)) fail(400, 'Horário inválido.');
    const token = tx(() => {
      const job = plan(body, { online: true });
      const offer = body.quote ? quoteByToken(text(body.quote, 64)) : null;
      if (offer?.valid && offer.size === job.size && String(offer.services) === String(job.items.map((i) => i.service_id))) job.price_cents = offer.price_cents;
      else if (offer) fail(409, 'Este orçamento não vale mais para essa escolha. Peça um novo ou agende sem ele.');
      const [date, time] = body.start.split('T');
      if (!availability(job.duration, date, 1)[0].slots.some((s) => s.time === time))
        fail(409, 'Esse horário acabou de ser ocupado. Escolha outro.');
      const client = clientFor(name, phone);
      const open = get(`SELECT COUNT(*) AS n FROM appointments WHERE client_id = ? AND start > ?
        AND status IN ('scheduled','confirmed')`, client.id, localNow()).n;
      if (open >= 3) fail(409, 'Limite de agendamentos em aberto atingido. Fale conosco para marcar mais.');
      if (offer) run('UPDATE quotes SET used = ? WHERE token = ?', localNow(), body.quote);
      return insertAppointment({ job, client, name, start: body.start, status: 'scheduled', origin: 'online', note }).token;
    });
    const a = byToken(token);
    notify('Novo agendamento', `${a.name}, ${a.service}, ${when(a.start)}`);
    return a;
  }
  route('POST', '/api/appointments', ({ body, ip }) => bookOnline(body, ip));
  route('GET', '/api/appointments/:token', ({ params }) => byToken(params.token));
  function cancelOnline(token) {
    const a = byToken(token);
    if (!['scheduled', 'confirmed'].includes(a.status) || a.start <= localNow())
      fail(409, 'Este agendamento não pode mais ser cancelado por aqui.');
    run(`UPDATE appointments SET status = 'cancelled' WHERE token = ?`, token);
    notify('Horário cancelado', `${a.name}, ${a.service}, ${when(a.start)}. A vaga abriu.`);
    return byToken(token);
  }
  route('POST', '/api/appointments/:token/cancel', ({ params }) => cancelOnline(params.token));
  function moveOnline(token, body, ip) {
    limit(ip, 'book', 12, 36e5);
    if (!T.isLocal(body.start)) fail(400, 'Horário inválido.');
    const old = tx(() => {
      const a = movable(token);
      const [date, time] = body.start.split('T');
      if (!availability(minutes(a), date, 1, { ignoreId: a.id })[0].slots.some((s) => s.time === time))
        fail(409, 'Esse horário acabou de ser ocupado. Escolha outro.');
      run(`UPDATE appointments SET start = ?, end = ?, status = 'scheduled' WHERE id = ?`, body.start, T.addMinutes(body.start, minutes(a)), a.id);
      return a.start;
    });
    const a = byToken(token);
    notify('Horário remarcado', `${a.name}, ${a.service}: de ${when(old)} para ${when(a.start)}.`);
    return a;
  }
  route('POST', '/api/appointments/:token/move', ({ params, body, ip }) => moveOnline(params.token, body, ip));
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

  // ---------- atendente virtual ----------
  function missed(message) {
    // Sem dados pessoais: números longos e e-mails são apagados antes de guardar.
    const clean = message.replace(/\S+@\S+/g, '[e-mail]').replace(/\d[\d\s().-]{5,}\d/g, '[número]').slice(0, 200);
    const key = norm(clean).replace(/[^a-z0-9]+/g, ' ').trim();
    if (key.length < 3) return;
    run('DELETE FROM questions WHERE at < ?', T.addDays(today(), -90));
    if (get('SELECT COUNT(*) AS n FROM questions').n >= 200 && !get('SELECT 1 FROM questions WHERE key = ?', key)) return;
    run('INSERT INTO questions (key, text, at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET times = times + 1, at = excluded.at', key, clean, localNow());
  }
  // ---------- inteligência artificial (opcional) ----------
  function aiUsage() {
    const u = setting('ai_usage'), day = today(), month = day.slice(0, 7), utc = now().toISOString().slice(0, 10); // a cota grátis zera em UTC
    return { utc, units: u.utc === utc ? u.units : 0, day, messages: u.day === day ? u.messages : 0, usd: u.day === day ? u.usd : 0, month, month_usd: u.month === month ? u.month_usd : 0 };
  }
  const brain = ai && createBrain({ ...ai, ...(ai.make && { create: ai.make({ used: () => aiUsage().units, add: (n) => { const u = aiUsage(); save('ai_usage', { ...u, units: u.units + n }); } }) }), clock: () => now().getTime(), onUsage: (usd) => { const u = aiUsage(); save('ai_usage', { ...u, usd: u.usd + usd, month_usd: u.month_usd + usd }); } });
  const gpuBrain = gpu && { ...createBrain({ create: gpu.create, model: 'gratis', clock: () => now().getTime() }), exact: true };
  /** Tenta com a IA; se ela faltar, atrasar ou passar do limite do dia, as regras fixas respondem. */
  async function withBrain(fn, capped) {
    const u = aiUsage();
    if (!brain || (capped && u.messages >= (setting('attendant').daily ?? 300)) || (ai.make && u.units >= (capped ? CLIENTS : DAILY))) return fn(null);
    const counted = { ...brain, say: (...a) => { if (capped) { const n = aiUsage(); save('ai_usage', { ...n, messages: n.messages + 1 }); } return brain.say(...a); } };
    try { return await fn(counted); } catch (e) {
      if (e instanceof HttpError || e.status === 429 && !e.headers) throw e;
      console.error('IA indisponível:', e.status ?? '', String(e.message).slice(0, 200));
      return fn(null);
    }
  }
  route('POST', '/api/chat', ({ body, ip }) => {
    const { enabled, name, faq, facts = [] } = setting('attendant');
    if (!enabled) fail(404, 'O atendimento virtual está desligado.');
    limit(ip, 'chat', 150, 6e5);
    const tokens = Array.isArray(body.tokens) ? body.tokens.filter((t) => typeof t === 'string' && t.length < 64).slice(0, 20) : [];
    const input = { text: text(body.text, 600), value: text(body.value, 120), state: body.state, chat: text(body.chat, 40), tokens, me: body.me && typeof body.me === 'object' ? body.me : null };
    const agenda = {
      name, faq, known: facts, missed, today: today(), now: localNow(), info: () => ({ ...publicInfo(), hours: setting('hours') }), booking: byToken, quote: (p) => plan(p),
      days: (p) => {
        const days = Math.min(60, setting('rules').horizonDays + 1);
        if (!p.booking) return availability(plan(p, { online: true }).duration, today(), days);
        const a = movable(p.booking);
        return availability(minutes(a), today(), days, { ignoreId: a.id });
      },
      book: (p) => bookOnline(p, ip), move: (token, start) => moveOnline(token, { start }, ip), cancel: cancelOnline,
      message: (m) => {
        limit(ip, 'message', 5, 36e5);
        run('INSERT INTO messages (name, phone, text, at) VALUES (?,?,?,?)', text(m.name, 80, 'nome'), phoneBR(m.phone), text(m.text, 600, 'recado'), localNow());
        notify('Recado de cliente', `${m.name} pediu um retorno.`);
      },
    };
    return withBrain((b) => converse(input, agenda, b), !input.value);
  });

  // ---------- comandos da profissional ----------
  const names = (ids) => ids.map((id) => service(id).name).join(' + ');
  const clientsNamed = (name) => {
    const parts = norm(String(name)).split(/\s+/).filter(Boolean);
    return parts.length ? all('SELECT id, name, phone FROM clients ORDER BY name COLLATE NOCASE').filter((c) => parts.every((p) => norm(c.name).split(/\s+/).some((x) => x.startsWith(p)))) : [];
  };
  function person(d) {
    // Modelos menores às vezes pulam a busca ou erram o id: o nome falado é que vale.
    if (d.name && !d.phone) {
      const found = clientsNamed(d.name);
      if (!found.some((c) => c.id === d.client_id)) {
        if (found.length > 1) fail(409, `Há mais de uma cliente com esse nome: ${found.slice(0, 5).map((c) => c.name).join(', ')}. Pergunte qual é.`);
        if (found.length || d.client_id != null) d = { ...d, client_id: found[0]?.id ?? null };
      }
    }
    if (d.client_id != null) return get('SELECT id, name, phone FROM clients WHERE id = ?', d.client_id) || fail(404, 'Cliente não encontrada. Procure de novo pelo nome.');
    const name = text(d.name, 80, 'nome da cliente');
    if (!d.phone) fail(400, `${name} é cliente nova: falta o WhatsApp com DDD.`);
    const phone = phoneBR(d.phone), known = get('SELECT id, name, phone FROM clients WHERE phone = ?', phone);
    return known ?? { id: null, name, phone };
  }
  /** Valida uma proposta e devolve o cartão que a tela mostra. É refeito na hora de executar. */
  function check(kind, d) {
    const money = (c) => (c == null ? 'valor a combinar' : `R$ ${(c / 100).toFixed(2).replace('.', ',')}`), card = (title, lines, data) => ({ kind, title, lines, data });
    const job = () => { const j = plan(d); if (d.price_cents != null) j.price_cents = int(d.price_cents, 0, 1e8, 'valor'); return j; };
    if (kind === 'teach') {
      const fact = text(d.fact, 300, 'o que ensinar');
      const q = d.question_id != null ? get('SELECT id, text FROM questions WHERE id = ?', d.question_id) || fail(404, 'Dúvida não encontrada. Veja as pendências de novo.') : null;
      return card('Ensinar à atendente', [...(q ? [`Dúvida: ${q.text}`] : []), fact], { fact, ...(q && { question_id: q.id }) });
    }
    if (kind === 'learn') {
      const phrase = text(d.phrase, 80, 'a frase do comando'), action = text(d.action, 300, 'o que fazer');
      if (plainKey(phrase).length < 3) fail(400, 'Diga uma frase um pouco maior para o comando.');
      return card('Aprender comando', [`Quando você disser: “${phrase}”`, `Eu faço: ${action}`], { phrase, action });
    }
    if (kind === 'unlearn') {
      const c = all('SELECT * FROM learned').find((x) => x.key === plainKey(text(d.phrase, 80))) || fail(404, 'Não encontrei esse comando entre os aprendidos.');
      return card('Esquecer comando', [`“${c.phrase}”`, c.action], { phrase: c.phrase });
    }
    if (kind === 'forget') {
      if (!(setting('attendant').facts ?? []).includes(d.fact)) fail(404, 'Não encontrei esse fato entre os ensinados.');
      return card('Esquecer', [d.fact], { fact: d.fact });
    }
    if (kind === 'book') {
      if (!T.isLocal(d.start)) fail(400, 'Diga o dia e a hora.');
      if (d.start < localNow()) fail(400, 'Esse horário já passou.');
      const c = person(d), j = job();
      assertFree(d.start, T.addMinutes(d.start, j.duration));
      return card('Agendar', [c.name, names(d.services) + (j.size ? `, cabelo ${j.size.toLowerCase()}` : ''), when(d.start), money(j.price_cents)], { ...(c.id ? { client_id: c.id } : { name: c.name, phone: c.phone }), services: d.services, size: j.size, start: d.start, price_cents: d.price_cents ?? null });
    }
    if (kind === 'move' || kind === 'cancel') {
      const a = apptById(d.id);
      if (!['scheduled', 'confirmed'].includes(a.status) || a.started) fail(409, 'Esse atendimento não pode mais ser alterado.');
      if (kind === 'cancel') return card('Cancelar atendimento', [a.name, a.service, when(a.start)], { id: a.id });
      if (!T.isLocal(d.start)) fail(400, 'Diga o dia e a hora.');
      assertFree(d.start, T.addMinutes(d.start, minutes(a)), a.id);
      return card('Remarcar', [a.name, a.service, `De ${when(a.start)}`, `Para ${when(d.start)}`], { id: a.id, start: d.start });
    }
    if (kind === 'confirm') {
      const a = apptById(d.id);
      if (a.status !== 'scheduled') fail(409, 'Esse atendimento não está a confirmar.');
      return card('Confirmar horário', [a.name, a.service, when(a.start)], { id: a.id });
    }
    if (kind === 'price') {
      const x = service(d.service_id), cents = int(d.price_cents, 100, 1e8, 'preço');
      return card('Mudar preço', [x.name, `De ${money(x.price_cents)}`, `Para ${money(cents)}`], { service_id: x.id, price_cents: cents });
    }
    if (kind === 'quote') {
      const c = person(d), j = job(), days = int(d.days ?? 7, 1, 90, 'validade'), note = text(d.note, 300);
      return card('Orçamento', [c.name, names(d.services) + (j.size ? `, cabelo ${j.size.toLowerCase()}` : ''), money(j.price_cents), `Vale por ${days} dias`, ...(note ? [note] : [])],
        { ...(c.id ? { client_id: c.id } : { name: c.name, phone: c.phone }), services: d.services, size: j.size, price_cents: d.price_cents ?? null, days, note });
    }
    if (kind === 'reply') {
      const m = d.message_id != null ? get('SELECT * FROM messages WHERE id = ?', d.message_id) || fail(404, 'Recado não encontrado.') : null;
      const c = m ? { name: m.name, phone: m.phone } : person(d), body = text(d.text, 1000, 'mensagem');
      return card('Responder', [c.name, body], { phone: c.phone, name: c.name, text: body, ...(m && { message_id: m.id }) });
    }
    if (kind === 'block') {
      if (!T.isLocal(d.start) || !T.isLocal(d.end) || d.end <= d.start) fail(400, 'Confira início e fim do bloqueio.');
      return card('Bloquear agenda', [`De ${when(d.start)}`, `Até ${when(d.end)}`, text(d.reason, 120)], { start: d.start, end: d.end, reason: text(d.reason, 120) });
    }
    return fail(400, 'Comando desconhecido.');
  }
  adminRoute('POST', '/command/run', ({ body }) => tx(() => {
    const { data } = check(text(body.kind, 20), body.data && typeof body.data === 'object' ? body.data : {});
    const attendant = setting('attendant'), known = attendant.facts ?? [];
    switch (body.kind) {
      case 'teach': {
        if (known.length >= 120) fail(409, 'A atendente já guarda 120 fatos. Apague algum em Ajustes.');
        if (data.question_id) run('DELETE FROM questions WHERE id = ?', data.question_id);
        if (!known.includes(data.fact)) save('attendant', { ...attendant, facts: [...known, data.fact] });
        return { done: 'Aprendido.' };
      }
      case 'learn':
        if (get('SELECT COUNT(*) AS n FROM learned').n >= 60) fail(409, 'Já guardo 60 comandos. Apague algum em Ajustes.');
        run('INSERT INTO learned (key, phrase, action, created) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET phrase = excluded.phrase, action = excluded.action', plainKey(data.phrase), data.phrase, data.action, localNow());
        return { done: 'Comando aprendido.' };
      case 'unlearn': run('DELETE FROM learned WHERE key = ?', plainKey(data.phrase)); return { done: 'Comando esquecido.' };
      case 'forget': save('attendant', { ...attendant, facts: known.filter((f) => f !== data.fact) }); return { done: 'Esquecido.' };
      case 'book': {
        const c = person(data), job = plan(data);
        if (data.price_cents != null) job.price_cents = data.price_cents;
        const a = apptById(insertAppointment({ job, client: c.id ? c : clientFor(c.name, c.phone), name: c.name, start: data.start, status: 'confirmed', origin: 'painel', note: '' }).id);
        return { done: 'Agendado.', whatsapp: { phone: a.phone, kind: 'booked', name: a.name, service: a.service, start: a.start, token: a.token } };
      }
      case 'confirm': {
        run(`UPDATE appointments SET status = 'confirmed' WHERE id = ?`, data.id);
        const a = apptById(data.id);
        return { done: 'Confirmado.', whatsapp: { phone: a.phone, kind: 'booked', name: a.name, service: a.service, start: a.start, token: a.token } };
      }
      case 'price': run('UPDATE services SET price_cents = ? WHERE id = ?', data.price_cents, data.service_id); return { done: 'Preço atualizado.' };
      case 'move': {
        const a = apptById(data.id);
        run('UPDATE appointments SET start = ?, end = ? WHERE id = ?', data.start, T.addMinutes(data.start, minutes(a)), a.id);
        return { done: 'Remarcado.', whatsapp: { phone: a.phone, kind: 'moved', name: a.name, service: a.service, start: data.start, token: a.token } };
      }
      case 'cancel': {
        const a = apptById(data.id);
        run(`UPDATE appointments SET status = 'cancelled' WHERE id = ?`, a.id);
        return { done: 'Cancelado.', whatsapp: { phone: a.phone, kind: 'cancelled', name: a.name, service: a.service, start: a.start } };
      }
      case 'quote': {
        const c = person(data), owner = c.id ? c : clientFor(c.name, c.phone), job = plan(data), token = newToken(), valid = T.addDays(today(), data.days);
        run('INSERT INTO quotes (token, client_id, services, size, price_cents, note, valid_until, created) VALUES (?,?,?,?,?,?,?,?)',
          token, owner.id, JSON.stringify(data.services), job.size, data.price_cents ?? job.price_cents, data.note, valid, localNow());
        return { done: 'Orçamento criado.', whatsapp: { phone: c.phone, kind: 'quote', name: c.name, service: names(data.services), price_cents: data.price_cents ?? job.price_cents, valid, token } };
      }
      case 'reply':
        if (data.message_id) run('DELETE FROM messages WHERE id = ?', data.message_id);
        return { done: 'Mensagem pronta.', whatsapp: { phone: data.phone, kind: 'text', text: data.text } };
      default: run('INSERT INTO blocks (start, end, reason) VALUES (?,?,?)', data.start, data.end, data.reason); return { done: 'Período bloqueado.' };
    }
  }));
  function openDesk() {
    const { faq, facts = [] } = setting('attendant');
    const day = (d) => (T.isDate(d) ? d : fail(400, 'Data inválida.'));
    return {
      today: today(), now: localNow(), faq, known: facts, learned: all('SELECT phrase, action FROM learned ORDER BY id'), info: () => ({ ...publicInfo(), hours: setting('hours') }), check,
      // Telefones não vão para a IA; ela trabalha com o id da cliente.
      find: (name) => clientsNamed(name).slice(0, 8)
        .map((c) => ({ id: c.id, nome: c.name, final_telefone: c.phone.slice(-4),
          proximos: all(`SELECT a.id, a.start, ${LABEL} AS service FROM appointments a WHERE a.client_id = ? AND a.status IN ('scheduled','confirmed') AND a.start >= ? ORDER BY a.start LIMIT 5`, c.id, localNow()).map((a) => ({ atendimento_id: a.id, inicio: a.start, procedimentos: a.service })),
          ultimo: get(`SELECT a.start, ${LABEL} AS service FROM appointments a WHERE a.client_id = ? AND a.status = 'done' ORDER BY a.start DESC LIMIT 1`, c.id) ?? null })),
      agenda: (from, to) => ({
        atendimentos: appts(`WHERE a.start >= ? AND a.start < ? AND a.status != 'cancelled' ORDER BY a.start LIMIT 80`, day(from), T.addDays(day(to), 1)).map((a) => ({ atendimento_id: a.id, inicio: a.start, fim: a.end, cliente: a.name, procedimentos: a.service, situacao: { scheduled: 'a confirmar', confirmed: 'confirmado', done: 'realizado', no_show: 'faltou' }[a.status] })),
        bloqueios: all('SELECT start AS inicio, end AS fim, reason AS motivo FROM blocks WHERE start < ? AND end > ?', T.addDays(to, 1), from) }),
      slots: (p, from) => availability(plan(p).duration, day(from), 14, { desk: true }).filter((d) => d.slots.length).slice(0, 7).map((d) => ({ dia: d.date, horarios: d.slots.map((x) => x.time) })),
      cash: (from, to) => {
        const end = T.addDays(day(to), 1), r = get('SELECT COALESCE(SUM(amount_cents),0) AS v, COALESCE(SUM(fee_cents),0) AS t, COUNT(DISTINCT appointment_id) AS n FROM payments WHERE at >= ? AND at < ?', day(from), end);
        return { recebido_reais: r.v / 100, taxas_reais: r.t / 100, atendimentos_pagos: r.n,
          a_receber_reais: get(`SELECT COALESCE(SUM(a.price_cents - (SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE appointment_id = a.id)),0) AS n FROM appointments a WHERE a.status = 'done' AND a.price_cents > 0`).n / 100 };
      },
      pending: () => ({ recados: all('SELECT id AS recado_id, name AS nome, text AS recado, at AS quando FROM messages ORDER BY id LIMIT 20'), duvidas: all('SELECT id AS duvida_id, text AS pergunta, times AS vezes FROM questions ORDER BY times DESC LIMIT 15'),
        a_confirmar: get(`SELECT COUNT(*) AS n FROM appointments WHERE status = 'scheduled' AND start >= ?`, localNow()).n }),
    };
  }
  adminRoute('POST', '/command', ({ body }) => {
    const input = { text: text(body.text, 1000, 'comando'), chat: text(body.chat, 40), pending: (Array.isArray(body.pending) ? body.pending : []).slice(0, 8).map((x) => text(x, 200)).filter(Boolean) }, desk = openDesk(), rest = () => withBrain((b) => command(input, desk, b), false);
    // Em conversa, ou com a GPU já ligada, quem pensa é o nosso modelo. Se ele falhar, segue como antes.
    if (!gpu || !(body.live === true || gpu.ready())) return rest();
    return command(input, desk, gpuBrain).catch((e) => {
      if (e instanceof HttpError || e.status === 429 && !e.headers) throw e;
      console.error('Assistente na GPU falhou:', String(e.message).slice(0, 200));
      return rest();
    });
  });

  // ---------- conversa por voz na nossa GPU (opcional) ----------
  const needGpu = (ip) => { if (!gpu) fail(404, 'A conversa por voz não está ligada no servidor.'); limit(ip, 'live', 900, 36e5); };
  adminRoute('GET', '/live', () => ({ on: !!gpu }));
  adminRoute('POST', '/live/wake', ({ ip }) => { needGpu(ip); return { ready: gpu.wake() }; });
  adminRoute('POST', '/live/hear', async ({ body, ip }) => {
    needGpu(ip);
    if (typeof body.audio !== 'string' || !/^UklGR[\w+/=]+$/.test(body.audio)) fail(400, 'Áudio inválido.');
    // Nomes que o ouvido deve reconhecer: procedimentos e clientes com horário por perto.
    const near = all(`SELECT DISTINCT booked_name AS n FROM appointments WHERE start >= ? AND start < ? LIMIT 25`, T.addDays(today(), -3), T.addDays(today(), 15)).map((x) => x.n);
    return { text: await gpu.hear(body.audio, [...all('SELECT name AS n FROM services WHERE active = 1 LIMIT 25').map((x) => x.n), ...near].join(', ')) };
  }, { maxBody: 2_000_000 });
  adminRoute('POST', '/live/speak', async ({ body, ip }) => { needGpu(ip); return { audio: await gpu.speak(text(body.text, 1500, 'texto')) }; });
  adminRoute('DELETE', '/learned/:id', ({ params }) => { run('DELETE FROM learned WHERE id = ?', params.id); return { ok: true }; });
  adminRoute('DELETE', '/messages/:id', ({ params }) => { run('DELETE FROM messages WHERE id = ?', params.id); return { ok: true }; });
  if (gpu) gpu.onStart = (i) => save('voice_seen', { at: localNow(), card: String(i.placa ?? '').slice(0, 60), seconds: Number(i.partida) || 0, parts: Object.fromEntries(Object.entries(i.tempos ?? {}).slice(0, 5).map(([k, v]) => [k.slice(0, 20), Number(v) || 0])), on: Object.fromEntries(Object.entries(i.na_placa ?? {}).slice(0, 5).map(([k, v]) => [k.slice(0, 20), v === true])) });
  /** Onde a voz rodou na última vez e como foi o último teste. */
  function voiceStatus() {
    let test = null;
    try {
      const { passed, at, lines } = voiceReport();
      const bad = lines.find((l) => l.startsWith('FALHA')) ?? lines.at(-1) ?? '';
      test = { passed: passed === true, at: T.localNow(new Date(at)), card: /^ok\s+placa \(.*?: ([^,\n]+)/m.exec(lines.join('\n'))?.[1] ?? '', ...(passed !== true && { reason: bad.replace(/^FALHA\s+/, '').slice(0, 200) }) };
    } catch { /* ainda não houve teste */ }
    return { last: setting('voice_seen'), test };
  }
  adminRoute('GET', '/attendant', () => ({ facts: [], daily: 300, ...setting('attendant'), gpu: !!gpu, voice: gpu ? voiceStatus() : null, learned: all('SELECT * FROM learned ORDER BY phrase'), ai: !!ai, free: !!ai?.make, quota: DAILY, usage: aiUsage() }));
  adminRoute('PUT', '/attendant', ({ body }) => {
    if (!Array.isArray(body.faq) || body.faq.length > 60) fail(400, 'Confira as respostas.');
    const old = setting('attendant'), facts = body.facts ?? old.facts ?? [];
    if (!Array.isArray(facts) || facts.length > 120) fail(400, 'Confira o que foi ensinado.');
    save('attendant', { facts: facts.map((f) => text(f, 300)).filter(Boolean), daily: body.daily === undefined ? old.daily ?? 300 : int(body.daily, 0, 5000, 'limite por dia'), enabled: body.enabled === true, name: text(body.name, 40, 'nome do atendente'), faq: body.faq.map((f) => {
      const phrases = (Array.isArray(f?.phrases) ? f.phrases : []).slice(0, 12).map((p) => text(p, 150)).filter(Boolean);
      if (!phrases.length) fail(400, 'Escreva ao menos uma pergunta.');
      return { phrases, answer: text(f.answer, 600, 'resposta') };
    }) });
    return setting('attendant');
  });
  adminRoute('DELETE', '/questions/:id', ({ params }) => { run('DELETE FROM questions WHERE id = ?', params.id); return { ok: true }; });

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
    const list = all(`SELECT a.token, a.start, a.end, c.name, ${LABEL} AS service FROM appointments a
      JOIN clients c ON c.id = a.client_id
      WHERE a.status != 'cancelled' AND a.start >= ?`, T.addDays(today(), -30));
    return { ics: ics(list.map((a) => ({ ...a, title: `${a.name} · ${a.service}` })), `Agenda ${setting('business').name}`) };
  });

  const cookie = (value, maxAge, secure) =>
    `sid=${value}; Path=${basePath}/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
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

  const APPT = `SELECT a.id, a.token, a.start, a.end, a.status, a.origin, a.note, a.booked_name, a.client_id,
    a.size, a.price_cents, a.started, a.finished, a.record, c.name, c.phone, ${LABEL} AS service,
    (SELECT json_group_array(service_id) FROM (SELECT service_id FROM appointment_items WHERE appointment_id = a.id ORDER BY id)) AS services,
    (SELECT COALESCE(SUM(amount_cents), 0) FROM payments WHERE appointment_id = a.id) AS paid_cents
    FROM appointments a JOIN clients c ON c.id = a.client_id`;
  const appts = (tail, ...a) => all(`${APPT} ${tail}`, ...a).map((x) => ({ ...x, services: JSON.parse(x.services) }));
  const apptById = (id) => appts('WHERE a.id = ?', id)[0] || fail(404, 'Atendimento não encontrado.');
  adminRoute('GET', '/agenda', ({ query }) => {
    const from = query.get('from'), to = query.get('to');
    if (!T.isDate(from) || !T.isDate(to)) fail(400, 'Período inválido.');
    const end = T.addDays(to, 1);
    return {
      now: localNow(),
      lastId: get('SELECT COALESCE(MAX(id), 0) AS id FROM appointments').id,
      waiting: get('SELECT COUNT(*) AS n FROM waitlist').n,
      hours: setting('hours'),
      appointments: appts(`WHERE a.start < ? AND a.end > ? AND a.status != 'cancelled' ORDER BY a.start`, end, from),
      blocks: all('SELECT * FROM blocks WHERE start < ? AND end > ? ORDER BY start', end, from),
    };
  });
  adminRoute('POST', '/appointments', ({ body }) => {
    if (!T.isLocal(body.start)) fail(400, 'Informe data e hora.');
    const name = text(body.name, 80, 'nome');
    const phone = phoneBR(body.phone);
    const note = text(body.note, 500);
    return tx(() => {
      const job = plan(body);
      if (body.price_cents !== undefined) job.price_cents = body.price_cents === null ? null : int(body.price_cents, 0, 1e8, 'preço');
      assertFree(body.start, T.addMinutes(body.start, job.duration));
      const { id } = insertAppointment({ job, client: clientFor(name, phone), name, start: body.start, status: 'confirmed', origin: 'painel', note });
      return apptById(id);
    });
  });
  adminRoute('GET', '/slots', ({ query }) => {
    const from = query.get('from') || today();
    if (!T.isDate(from)) fail(400, 'Data inválida.');
    return { days: availability(plan(fromQuery(query)).duration, from, 14, { desk: true, ignoreId: Number(query.get('ignore')) || 0 }) };
  });
  adminRoute('PATCH', '/appointments/:id', ({ params, body }) => tx(() => {
    const a = get('SELECT * FROM appointments WHERE id = ?', params.id) || fail(404, 'Atendimento não encontrado.');
    const status = body.status ?? a.status;
    if (!['scheduled', 'confirmed', 'done', 'no_show', 'cancelled'].includes(status)) fail(400, 'Situação inválida.');
    const start = body.start ?? a.start;
    if (!T.isLocal(start)) fail(400, 'Horário inválido.');
    // Trocar procedimentos ou comprimento recalcula tempo e preço, salvo se vierem ajustados à mão.
    const job = body.services ? plan(body) : null;
    const length = body.duration === undefined ? job?.duration ?? minutes(a) : int(body.duration, 5, 720, 'duração');
    let price = job ? job.price_cents : a.price_cents;
    if (body.price_cents !== undefined) price = body.price_cents === null ? null : int(body.price_cents, 0, 1e8, 'preço');
    const paid = get('SELECT COALESCE(SUM(amount_cents), 0) AS n FROM payments WHERE appointment_id = ?', a.id).n;
    if (paid > 0 && ['cancelled', 'no_show'].includes(status)) fail(409, 'Há pagamento registrado. Remova o pagamento antes.');
    if (paid > (price ?? 0) && paid > 0) fail(409, 'O valor não pode ficar menor que o já recebido.');
    const end = T.addMinutes(start, length);
    if (status !== 'cancelled' && (start !== a.start || end !== a.end || a.status === 'cancelled')) assertFree(start, end, a.id);
    const started = body.started === undefined ? a.started : body.started ? a.started ?? localNow() : null;
    run('UPDATE appointments SET status = ?, start = ?, end = ?, note = ?, record = ?, price_cents = ?, size = ?, service_id = ?, started = ?, finished = ? WHERE id = ?',
      status, start, end, body.note === undefined ? a.note : text(body.note, 500), body.record === undefined ? a.record : text(body.record, 3000),
      price, job ? job.size : a.size, job ? job.items[0].service_id : a.service_id, started, status === 'done' ? a.finished ?? localNow() : null, a.id);
    if (job) saveItems(a.id, job.items);
    return apptById(a.id);
  }));

  // ---------- atendimento e caixa ----------
  function pay(id, list) {
    const a = apptById(id);
    if (!Array.isArray(list) || list.length > 6) fail(400, 'Confira os pagamentos.');
    const pricing = setting('pricing');
    let total = a.paid_cents;
    for (const p of list) {
      if (!Object.hasOwn(METHODS, p?.method)) fail(400, 'Escolha a forma de pagamento.');
      const amount = int(p.amount_cents, 1, 1e8, 'pagamento');
      total += amount;
      run('INSERT INTO payments (appointment_id, at, method, amount_cents, fee_cents, label) VALUES (?,?,?,?,?,?)',
        id, localNow(), p.method, amount, Math.round((amount * (pricing.fees[p.method] + pricing.tax)) / 100), a.service);
    }
    if (total > (a.price_cents ?? 0)) fail(400, 'O valor recebido passou do total do atendimento.');
  }
  /** Primeiro bom horário perto da data ideal de retorno, no mesmo dia da semana e hora quando der. */
  function nextVisit(a) {
    const days = get(`SELECT MIN(s.return_days) AS n FROM appointment_items i JOIN services s ON s.id = i.service_id
      WHERE i.appointment_id = ? AND s.return_days > 0`, a.id).n;
    if (!days) return null;
    const due = T.addDays(a.start.slice(0, 10), days), from = T.addDays(due, -3);
    const services = all(`SELECT s.id, s.duration FROM appointment_items i JOIN services s ON s.id = i.service_id
      WHERE i.appointment_id = ? AND s.return_days = ?`, a.id, days);
    const gap = (d, t) => Math.abs(Date.parse(d) - Date.parse(due)) / 864e5 * 60 + (T.weekday(d) === T.weekday(a.start.slice(0, 10)) ? 0 : 200)
      + Math.abs(T.toMin(t) - T.toMin(a.start.slice(11)));
    const options = availability(services.reduce((n, s) => n + s.duration, 0), from < today() ? today() : from, 14, { desk: true })
      .flatMap((d) => d.slots.map((s) => ({ start: `${d.date}T${s.time}`, score: gap(d.date, s.time) - (s.best ? 20 : 0) })));
    options.sort((x, y) => x.score - y.score);
    return options.length ? { start: options[0].start, services: services.map((s) => s.id) } : null;
  }
  adminRoute('POST', '/appointments/:id/finish', ({ params, body }) => tx(() => {
    const a = apptById(params.id);
    if (['cancelled', 'done'].includes(a.status)) fail(409, 'Este atendimento já foi encerrado.');
    run(`UPDATE appointments SET status = 'done', finished = ?, price_cents = ?, record = ? WHERE id = ?`,
      localNow(), int(body.price_cents, 0, 1e8, 'valor'), text(body.record, 3000), a.id);
    pay(a.id, body.payments ?? []);
    return { appointment: apptById(a.id), next: nextVisit(a) };
  }));
  adminRoute('GET', '/appointments/:id/payments', ({ params }) => all('SELECT id, at, method, amount_cents FROM payments WHERE appointment_id = ? ORDER BY id', params.id));
  adminRoute('POST', '/appointments/:id/payments', ({ params, body }) => tx(() => { pay(params.id, [body]); return apptById(params.id); }));
  adminRoute('DELETE', '/payments/:id', ({ params }) => { run('DELETE FROM payments WHERE id = ?', params.id); return { ok: true }; });
  adminRoute('GET', '/caixa', ({ query }) => {
    const from = query.get('from'), to = query.get('to');
    if (!T.isDate(from) || !T.isDate(to)) fail(400, 'Período inválido.');
    const end = T.addDays(to, 1);
    const sums = get('SELECT COALESCE(SUM(amount_cents), 0) AS received, COALESCE(SUM(fee_cents), 0) AS fees FROM payments WHERE at >= ? AND at < ?', from, end);
    const work = get(`SELECT COUNT(DISTINCT a.id) AS visits, COALESCE(SUM(i.cost_cents), 0) AS cost FROM appointments a
      LEFT JOIN appointment_items i ON i.appointment_id = a.id WHERE a.status = 'done' AND a.start >= ? AND a.start < ?`, from, end);
    return {
      ...sums, ...work,
      expected: get(`SELECT COALESCE(SUM(price_cents), 0) AS n FROM appointments WHERE status IN ('scheduled','confirmed') AND start >= ? AND start < ?`, from, end).n,
      methods: all('SELECT method, SUM(amount_cents) AS total FROM payments WHERE at >= ? AND at < ? GROUP BY method ORDER BY total DESC', from, end),
      services: all(`WITH parts AS (SELECT appointment_id, SUM(price_cents) AS sum, COUNT(*) AS n FROM appointment_items GROUP BY appointment_id)
        -- O valor final cobrado é repartido entre os procedimentos, na proporção do preço de cada um.
        SELECT i.name, COUNT(*) AS n, CAST(ROUND(SUM(a.price_cents * CASE WHEN p.sum > 0 THEN COALESCE(i.price_cents, 0) * 1.0 / p.sum ELSE 1.0 / p.n END)) AS INTEGER) AS total
        FROM appointment_items i JOIN appointments a ON a.id = i.appointment_id JOIN parts p ON p.appointment_id = a.id
        WHERE a.status = 'done' AND a.start >= ? AND a.start < ? GROUP BY i.service_id ORDER BY total DESC, n DESC LIMIT 8`, from, end),
      open: appts(`WHERE a.status = 'done' AND a.price_cents > (SELECT COALESCE(SUM(amount_cents), 0) FROM payments WHERE appointment_id = a.id) ORDER BY a.start DESC LIMIT 50`),
    };
  });

  adminRoute('GET', '/clients', () => all(`SELECT c.*,
      (SELECT MAX(start) FROM appointments WHERE client_id = c.id AND status = 'done') AS last_visit,
      (SELECT MIN(start) FROM appointments WHERE client_id = c.id AND status IN ('scheduled','confirmed') AND start >= ?) AS next_visit,
      (SELECT COUNT(*) FROM appointments WHERE client_id = c.id AND status = 'done') AS visits,
      (SELECT COUNT(*) FROM appointments WHERE client_id = c.id AND status = 'no_show') AS no_shows,
      (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p JOIN appointments a ON a.id = p.appointment_id WHERE a.client_id = c.id) AS spent_cents
    FROM clients c ORDER BY c.name COLLATE NOCASE`, localNow()));
  adminRoute('GET', '/clients/:id/history', ({ params }) => appts('WHERE a.client_id = ? ORDER BY a.start DESC LIMIT 50', params.id));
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
    run('DELETE FROM messages WHERE phone = ?', c.phone);
    run('DELETE FROM clients WHERE id = ?', c.id);
    return { ok: true };
  }));

  adminRoute('GET', '/radar', () => ({
    // Quem já passou (ou está a 7 dias) da data ideal de retorno e não tem nada marcado.
    returns: all(`WITH last AS (SELECT id, client_id, MAX(start) AS start FROM appointments WHERE status = 'done' GROUP BY client_id),
      due AS (SELECT a.id, a.client_id, a.start, (SELECT MIN(s.return_days) FROM appointment_items i JOIN services s ON s.id = i.service_id
        WHERE i.appointment_id = a.id AND s.return_days > 0) AS days FROM last a)
      SELECT c.id, c.name, c.phone, ${LABEL} AS service, a.start AS last_visit, date(a.start, '+' || a.days || ' days') AS due
      FROM due a JOIN clients c ON c.id = a.client_id
      WHERE a.days > 0 AND due <= ? AND NOT EXISTS (SELECT 1 FROM appointments f WHERE f.client_id = c.id
        AND f.status IN ('scheduled','confirmed') AND f.start >= ?) ORDER BY due`, T.addDays(today(), 7), localNow()),
    pending: appts(`WHERE a.status = 'scheduled' AND a.start >= ? ORDER BY a.start`, localNow()),
    // Passou do horário e ninguém disse se aconteceu.
    unclosed: appts(`WHERE a.status IN ('scheduled','confirmed') AND a.end < ? ORDER BY a.start DESC LIMIT 30`, localNow()),
    messages: all('SELECT * FROM messages ORDER BY id'),
    questions: all('SELECT id, text, times, at FROM questions ORDER BY times DESC, id DESC LIMIT 30'),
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
    text(b.name, 80, 'nome do procedimento'), text(b.description, 300), text(b.category, 40), int(b.duration, 5, 600, 'duração'),
    b.price_cents == null ? null : int(b.price_cents, 0, 1e8, 'preço'), int(b.cost_cents ?? 0, 0, 1e8, 'custo de material'),
    b.sized === true ? 1 : 0, int(b.return_days ?? 0, 0, 730, 'retorno'), b.active === false ? 0 : 1,
  ];
  // `real` é a duração média medida nos atendimentos com início e fim registrados (mínimo de 3).
  adminRoute('GET', '/services', () => all(`SELECT s.*, (SELECT CASE WHEN COUNT(*) >= 3 THEN CAST(AVG(m) AS INTEGER) END FROM (
      SELECT (julianday(a.finished) - julianday(a.started)) * 1440 AS m FROM appointments a WHERE a.service_id = s.id AND a.status = 'done'
      AND a.size = '' AND a.started IS NOT NULL AND (SELECT COUNT(*) FROM appointment_items WHERE appointment_id = a.id) = 1
      AND m BETWEEN 5 AND 720 ORDER BY a.start DESC LIMIT 20)) AS real FROM services s ORDER BY active DESC, category COLLATE NOCASE, id`));
  adminRoute('POST', '/services', ({ body }) => {
    run('INSERT INTO services (name, description, category, duration, price_cents, cost_cents, sized, return_days, active) VALUES (?,?,?,?,?,?,?,?,?)', ...serviceFields(body));
    return { ok: true };
  });
  adminRoute('PATCH', '/services/:id', ({ params, body }) => {
    const r = run('UPDATE services SET name=?, description=?, category=?, duration=?, price_cents=?, cost_cents=?, sized=?, return_days=?, active=? WHERE id=?', ...serviceFields(body), params.id);
    if (!r.changes) fail(404, 'Procedimento não encontrado.');
    return { ok: true };
  });
  // Reajuste geral, arredondado para real inteiro. Horários já marcados mantêm o preço combinado.
  adminRoute('POST', '/services/adjust', ({ body }) => {
    const pct = int(body.pct, -50, 100, 'reajuste');
    return { changed: Number(run('UPDATE services SET price_cents = CAST(ROUND(price_cents * (100 + ?) / 10000.0) AS INTEGER) * 100 WHERE price_cents > 0 AND active = 1', pct).changes) };
  });
  adminRoute('GET', '/pricing', () => setting('pricing'));
  adminRoute('PUT', '/pricing', ({ body }) => {
    const pct = (v, max, label) => (typeof v === 'number' && v >= 0 && v <= max ? Math.round(v * 100) / 100 : fail(400, `Valor inválido: ${label}.`));
    if (!Array.isArray(body.sizes) || body.sizes.length > 6) fail(400, 'Confira os comprimentos.');
    const next = {
      monthly_cents: int(body.monthly_cents, 0, 1e9, 'despesas do mês'), income_cents: int(body.income_cents, 0, 1e9, 'quanto quer receber'),
      hours: int(body.hours, 0, 744, 'horas por mês'), tax: pct(body.tax, 40, 'imposto'), margin: pct(body.margin, 80, 'margem'),
      fees: Object.fromEntries(Object.keys(METHODS).map((m) => [m, pct(body.fees?.[m], 30, `taxa de ${METHODS[m]}`)])),
      sizes: body.sizes.map((s) => ({ name: text(s?.name, 30, 'nome do comprimento'), pct: int(s.pct, 0, 300, 'acréscimo'), minutes: int(s.minutes, 0, 240, 'minutos a mais') })),
    };
    if (new Set(next.sizes.map((s) => s.name)).size !== next.sizes.length) fail(400, 'Há dois comprimentos com o mesmo nome.');
    if (next.tax + Math.max(...Object.values(next.fees)) + next.margin > 90) fail(400, 'Impostos, taxas e margem somam demais. Reduza algum deles.');
    save('pricing', next);
    return next;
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
    res.setHeader('Cache-Control', path.startsWith('/fonts/') ? 'public, max-age=31536000, immutable' : 'private, no-cache');
    if (req.headers['if-none-match'] === etag) { res.writeHead(304).end(); return; }
    res.setHeader('Content-Type', MIME[extname(file)] || 'application/octet-stream');
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  return async function handler(req, res) {
    try {
      const secure = trustProxy ? req.headers['x-forwarded-proto'] === 'https' : !!req.socket.encrypted;
      // Com proxy confiável, o último endereço é o que ele próprio acrescentou.
      let ip = (trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress;
      const visitor = req.headers['cf-connecting-ip'];
      if (trustProxy && isIP(visitor) && isIP(ip) && CLOUDFLARE.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4')) ip = visitor;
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
      // Publicada dentro de outro site, como em seusite.com/agenda.
      if (basePath && url.pathname === basePath) { res.writeHead(308, { Location: `${basePath}/${url.search}` }).end(); return; }
      if (basePath && url.pathname.startsWith(`${basePath}/`)) url.pathname = url.pathname.slice(basePath.length);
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
      const out = await r.handler({ params: match.groups ?? {}, query: url.searchParams, body, session, ip, isApp, secure, res });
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

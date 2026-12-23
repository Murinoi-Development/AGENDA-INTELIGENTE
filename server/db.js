import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { newVapidKeys } from './push.js';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

export const newToken = () => randomBytes(24).toString('base64url');
export const sha = (s) => createHash('sha256').update(s).digest('hex');

export function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(password, salt, 64).toString('hex')}`;
}
export function checkPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(scryptSync(password, Buffer.from(salt, 'hex'), 64), Buffer.from(hash, 'hex'));
}

const week = [['09:00', '12:00'], ['13:00', '18:00']];
const DEFAULTS = {
  business: {
    name: 'Roberta Freire',
    tagline: 'Terapia Capilar Integrativa',
    phone: '',
    address: '',
    instagram: 'robertafterapiacapilar_spa',
  },
  hours: { 0: [], 1: week, 2: week, 3: week, 4: week, 5: week, 6: [] },
  attendant: { enabled: true, name: 'Assistente virtual', faq: [], facts: [], daily: 300 },
  ai_usage: { day: '', messages: 0, usd: 0, month: '', month_usd: 0 },
  voice_seen: null,
  mirror: { enabled: false, daily: 40, key: '' },
  // Despesas e pró-labore começam zerados: sem eles, não há preço sugerido. Os comprimentos são um ponto de partida.
  pricing: {
    monthly_cents: 0, income_cents: 0, hours: 0, tax: 0, margin: 20, fees: { pix: 0, cash: 0, debit: 0, credit: 0 },
    sizes: [{ name: 'Curto', pct: 0, minutes: 0 }, { name: 'Médio', pct: 20, minutes: 15 },
      { name: 'Longo', pct: 40, minutes: 30 }, { name: 'Muito longo', pct: 60, minutes: 45 }],
  },
  rules: { step: 30, buffer: 10, leadHours: 3, horizonDays: 45 },
};
// Exemplos para começar; nomes, durações e preços se ajustam no painel.
const SERVICES = [
  ['Avaliação capilar', 'Primeira conversa e análise do couro cabeludo e dos fios.', 60, 0],
  ['Terapia capilar', 'Sessão de cuidado conforme o seu plano individual.', 90, 30],
  ['Retorno', 'Acompanhamento da evolução e ajustes do plano.', 45, 0],
];

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (
      hash TEXT PRIMARY KEY, admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS services (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      duration INTEGER NOT NULL, price_cents INTEGER, return_days INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT UNIQUE NOT NULL,
      notes TEXT NOT NULL DEFAULT '', created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS appointments (
      id INTEGER PRIMARY KEY, token TEXT UNIQUE NOT NULL,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      service_id INTEGER NOT NULL REFERENCES services(id),
      booked_name TEXT NOT NULL,
      start TEXT NOT NULL, end TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled'
        CHECK (status IN ('scheduled','confirmed','done','no_show','cancelled')),
      origin TEXT NOT NULL DEFAULT 'online', note TEXT NOT NULL DEFAULT '', created TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS appt_start ON appointments(start);
    CREATE INDEX IF NOT EXISTS appt_client ON appointments(client_id);
    CREATE TABLE IF NOT EXISTS blocks (
      id INTEGER PRIMARY KEY, start TEXT NOT NULL, end TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS waitlist (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL,
      service_id INTEGER NOT NULL REFERENCES services(id), preference TEXT NOT NULL DEFAULT '',
      created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS appointment_items (
      id INTEGER PRIMARY KEY, appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
      service_id INTEGER NOT NULL REFERENCES services(id), name TEXT NOT NULL, duration INTEGER NOT NULL,
      price_cents INTEGER, cost_cents INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS item_appt ON appointment_items(appointment_id);
    -- Se a cliente pedir exclusão, o valor recebido fica no caixa sem ligação com ela.
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY, appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
      at TEXT NOT NULL, method TEXT NOT NULL CHECK (method IN ('pix','cash','debit','credit')),
      amount_cents INTEGER NOT NULL, fee_cents INTEGER NOT NULL DEFAULT 0, label TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS pay_at ON payments(at);
    CREATE INDEX IF NOT EXISTS pay_appt ON payments(appointment_id);
    -- Perguntas que o atendente virtual não soube responder, sem nome nem contato.
    CREATE TABLE IF NOT EXISTS questions (
      id INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, text TEXT NOT NULL, times INTEGER NOT NULL DEFAULT 1, at TEXT NOT NULL);
    -- Recados deixados com a atendente, para a profissional responder.
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS quotes (
      id INTEGER PRIMARY KEY, token TEXT UNIQUE NOT NULL, client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      services TEXT NOT NULL, size TEXT NOT NULL DEFAULT '', price_cents INTEGER, note TEXT NOT NULL DEFAULT '',
      valid_until TEXT NOT NULL, created TEXT NOT NULL, used TEXT);
    -- Comandos que a profissional ensinou à assistente: a frase que ela diz e o que fazer.
    CREATE TABLE IF NOT EXISTS learned (
      id INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, phrase TEXT NOT NULL, action TEXT NOT NULL, created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY);
  `);

  // Bancos de versões anteriores ganham as colunas novas sem perder nada.
  const column = (table, name, type) => {
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  };
  column('services', 'category', `TEXT NOT NULL DEFAULT ''`);
  column('services', 'cost_cents', 'INTEGER NOT NULL DEFAULT 0');
  column('services', 'sized', 'INTEGER NOT NULL DEFAULT 0');
  column('appointments', 'size', `TEXT NOT NULL DEFAULT ''`);
  column('appointments', 'price_cents', 'INTEGER');
  column('appointments', 'started', 'TEXT');
  column('appointments', 'finished', 'TEXT');
  column('appointments', 'record', `TEXT NOT NULL DEFAULT ''`);
  db.exec(`INSERT INTO appointment_items (appointment_id, service_id, name, duration)
    SELECT a.id, s.id, s.name, CAST((julianday(a.end) - julianday(a.start)) * 1440 + 0.5 AS INTEGER)
    FROM appointments a JOIN services s ON s.id = a.service_id
    WHERE NOT EXISTS (SELECT 1 FROM appointment_items i WHERE i.appointment_id = a.id)`);

  const put = db.prepare('INSERT OR IGNORE INTO settings VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULTS)) put.run(k, JSON.stringify(v));
  put.run('feed', JSON.stringify(newToken()));
  put.run('vapid', JSON.stringify(newVapidKeys()));

  if (!db.prepare('SELECT 1 FROM services').get()) {
    const add = db.prepare('INSERT INTO services (name, description, duration, return_days) VALUES (?,?,?,?)');
    for (const s of SERVICES) add.run(...s);
  }
  return db;
}

/** Cria o primeiro acesso. Devolve a senha apenas quando foi gerada aqui. */
export function ensureAdmin(db, email, password) {
  if (db.prepare('SELECT 1 FROM admins').get()) return null;
  if (password && password.length < 10) throw new Error('ADMIN_PASSWORD precisa ter ao menos 10 caracteres.');
  const generated = password ? null : randomBytes(9).toString('base64url');
  db.prepare('INSERT INTO admins (email, password) VALUES (?, ?)')
    .run(email.trim().toLowerCase(), hashPassword(password || generated));
  return generated;
}

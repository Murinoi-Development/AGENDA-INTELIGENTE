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
  mirror: { enabled: false, daily: 40, key: '' },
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
    CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY);
  `);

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

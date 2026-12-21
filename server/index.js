import { createServer } from 'node:http';
import { openDb, ensureAdmin } from './db.js';
import { createApp } from './app.js';
import { dailyBackup } from './backup.js';

const path = process.env.DB_PATH || 'data/agenda.db';
const db = openDb(path);
const email = process.env.ADMIN_EMAIL || 'admin@agenda.local';
const generated = ensureAdmin(db, email, process.env.ADMIN_PASSWORD);
if (generated) console.log(`\nPrimeiro acesso ao painel\n  e-mail: ${email}\n  senha:  ${generated}\nTroque a senha em Ajustes.\n`);

const port = Number(process.env.PORT || 3000);
const server = createServer(createApp(db, {
  trustProxy: process.env.TRUST_PROXY === '1',
  siteUrl: process.env.SITE_URL,
  backup: () => dailyBackup(db, path, { force: true }),
}));

const copy = () => { try { dailyBackup(db, path); } catch (e) { console.error('Backup falhou:', e.message); } };
if (path !== ':memory:') { copy(); setInterval(copy, 36e5).unref(); }
server.listen(port, () => console.log(`Agenda em http://localhost:${port}  (painel: /admin)`));

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => { db.close(); process.exit(0); });
    server.closeIdleConnections();
  });
}

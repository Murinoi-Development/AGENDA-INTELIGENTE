import { createServer } from 'node:http';
import { openDb, ensureAdmin } from './db.js';
import { createApp } from './app.js';

const db = openDb(process.env.DB_PATH || 'data/agenda.db');
const email = process.env.ADMIN_EMAIL || 'admin@agenda.local';
const generated = ensureAdmin(db, email, process.env.ADMIN_PASSWORD);
if (generated) console.log(`\nPrimeiro acesso ao painel\n  e-mail: ${email}\n  senha:  ${generated}\nTroque a senha em Ajustes.\n`);

const port = Number(process.env.PORT || 3000);
const server = createServer(createApp(db, { trustProxy: process.env.TRUST_PROXY === '1' }));
server.listen(port, () => console.log(`Agenda em http://localhost:${port}  (painel: /admin)`));

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => { db.close(); process.exit(0); });
    server.closeIdleConnections();
  });
}

import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { openDb, ensureAdmin } from './db.js';
import { createApp } from './app.js';
import { MODELS, anthropic } from './ia.js';
import { FREE_MODELS, cloudflare } from './gratis.js';
import { createLocal } from './local.js';
import { dailyBackup } from './backup.js';

const path = process.env.DB_PATH || 'data/agenda.db';
const db = openDb(path);
const email = process.env.ADMIN_EMAIL || 'admin@agenda.local';
const generated = ensureAdmin(db, email, process.env.ADMIN_PASSWORD);
if (generated) console.log(`\nPrimeiro acesso ao painel\n  e-mail: ${email}\n  senha:  ${generated}\nTroque a senha em Ajustes.\n`);

const port = Number(process.env.PORT || 3000);
const { MODAL_URL, MODAL_KEY, MODAL_SECRET } = process.env;
if (MODAL_URL && !(MODAL_URL.startsWith('https://') && MODAL_KEY && MODAL_SECRET)) {
  console.error('Para usar a Modal, defina MODAL_URL (https), MODAL_KEY e MODAL_SECRET.');
  process.exit(1);
}

const { CF_TOKEN, CF_CONTA } = process.env;
const iaKey = process.env.ANTHROPIC_API_KEY, iaModel = process.env.IA_MODELO || MODELS[0];
if (iaKey && !CF_TOKEN && !MODELS.includes(iaModel)) { console.error(`IA_MODELO deve ser um destes: ${MODELS.join(', ')}.`); process.exit(1); }

const { VOZ_URL, VOZ_KEY, VOZ_SECRET } = process.env;
if (VOZ_URL && !(VOZ_URL.startsWith('https://') && VOZ_KEY && VOZ_SECRET)) { console.error('Para a voz na GPU, defina VOZ_URL (https), VOZ_KEY e VOZ_SECRET.'); process.exit(1); }

const basePath = (process.env.BASE_PATH || '').replace(/\/+$/, '');
if (basePath && !/^\/[\w-]+$/.test(basePath)) { console.error('BASE_PATH deve ser como /agenda.'); process.exit(1); }

const server = createServer(createApp(db, {
  trustProxy: process.env.TRUST_PROXY === '1',
  siteUrl: process.env.SITE_URL,
  basePath,
  modal: MODAL_URL ? { url: MODAL_URL, key: MODAL_KEY, secret: MODAL_SECRET } : undefined,
  ai: CF_TOKEN && CF_CONTA ? { model: 'gratis', make: cloudflare({ account: CF_CONTA, token: CF_TOKEN, first: FREE_MODELS.includes(process.env.IA_MODELO) ? process.env.IA_MODELO : undefined }) } : iaKey ? { model: iaModel, create: anthropic(iaKey, iaModel) } : undefined,
  gpu: VOZ_URL ? createLocal({ url: VOZ_URL, key: VOZ_KEY, secret: VOZ_SECRET }) : undefined,
  // Escrito por deploy/ligar-voz.sh depois de testar a voz na GPU.
  voiceReport: () => JSON.parse(readFileSync(join(dirname(path), 'voz.json'), 'utf8')),
  backup: () => dailyBackup(db, path, { force: true }),
}));

const copy = () => { try { dailyBackup(db, path); } catch (e) { console.error('Backup falhou:', e.message); } };
if (path !== ':memory:') { copy(); setInterval(copy, 36e5).unref(); }
server.listen(port, () => console.log(`Agenda em http://localhost:${port}${basePath}  (painel: ${basePath}/admin)`));

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => { db.close(); process.exit(0); });
    server.closeIdleConnections();
  });
}

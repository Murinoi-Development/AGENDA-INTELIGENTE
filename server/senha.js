// Cria uma nova senha para o painel e encerra todas as sessões.
import { randomBytes } from 'node:crypto';
import { openDb, hashPassword } from './db.js';

const db = openDb(process.env.DB_PATH || 'data/agenda.db');
const admin = db.prepare('SELECT * FROM admins ORDER BY id').get();
if (!admin) { console.error('Nenhum acesso criado ainda. Inicie o servidor primeiro.'); process.exit(1); }
const password = randomBytes(9).toString('base64url');
db.prepare('UPDATE admins SET password = ? WHERE id = ?').run(hashPassword(password), admin.id);
db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(admin.id);
db.close();
console.log(`E-mail: ${admin.email}\nNova senha: ${password}`);

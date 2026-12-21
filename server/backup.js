import { mkdirSync, readdirSync, rmSync, existsSync, renameSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { localNow } from './time.js';

const KEEP = 14;

/** Uma cópia íntegra por dia, mantendo as 14 mais recentes. Devolve o caminho da cópia de hoje. */
export function dailyBackup(db, dbPath, { force = false, now = new Date() } = {}) {
  const dir = join(dirname(dbPath), 'backups');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `agenda-${localNow(now).slice(0, 10)}.db`);
  if (existsSync(file) && !force) return file;
  const temp = `${file}.parcial`;
  rmSync(temp, { force: true });
  db.prepare('VACUUM INTO ?').run(temp);
  chmodSync(temp, 0o600);
  renameSync(temp, file);
  const old = readdirSync(dir).filter((f) => /^agenda-\d{4}-\d\d-\d\d\.db$/.test(f)).sort().slice(0, -KEEP);
  for (const f of old) rmSync(join(dir, f));
  return file;
}

// Copia o site para dentro do app e aponta para o servidor informado em API_URL.
import { cpSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const url = (process.env.API_URL || '').replace(/\/+$/, '');
if (!/^https:\/\/[^/]+$/.test(url)) {
  console.error('Informe o endereço do site com https. Exemplo:\n  API_URL=https://agenda.seudominio.com.br npm run sync');
  process.exit(1);
}
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
rmSync(here('www'), { recursive: true, force: true });
cpSync(here('../public'), here('www'), { recursive: true });
rmSync(here('www/sw.js'));
writeFileSync(here('www/config.js'), `export const API_BASE = ${JSON.stringify(url)};\n`);
console.log(`App apontando para ${url}`);

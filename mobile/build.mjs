// Copia o site para dentro do app, aponta para o servidor de API_URL e atualiza os projetos nativos.
// O endereço padrão fica em package.json (agenda.url); API_URL troca só nesta vez.
// Uso: node build.mjs [android|ios]
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const platform = process.argv[2];
const saved = JSON.parse(readFileSync(new URL('package.json', import.meta.url))).agenda?.url;
const url = (process.env.API_URL || saved || '').replace(/\/+$/, '');
const secure = /^https:\/\/[^/?#]+(\/[\w-]+)?$/.test(url);
// Endereços da rede local, só para testar a versão de depuração do Android sem publicar o site.
const local = platform === 'android' && /^http:\/\/(10|127|192\.168|172\.(1[6-9]|2\d|3[01]))\.[\d.]+(:\d+)?$/.test(url);
if (!secure && !local) {
  console.error('Informe o endereço do site com https. Exemplo:\n  API_URL=https://agenda.seudominio.com.br npm run android\nPara testar no emulador com a agenda deste computador:\n  npm run android:teste');
  process.exit(1);
}
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
rmSync(here('www'), { recursive: true, force: true });
cpSync(here('../public'), here('www'), { recursive: true });
rmSync(here('www/sw.js'));
writeFileSync(here('www/config.js'), `export const API_BASE = ${JSON.stringify(url)};\n`);

const { status } = spawnSync(process.execPath, [here('node_modules/@capacitor/cli/bin/capacitor'), 'sync', ...(platform ? [platform] : [])], { cwd: here('.'), stdio: 'inherit' });
if (status) process.exit(status);
if (local) {
  // Este arquivo é refeito a cada sincronização e não vai para o repositório.
  const path = here('android/app/src/main/assets/capacitor.config.json');
  const config = JSON.parse(readFileSync(path));
  config.android = { ...config.android, allowMixedContent: true };
  writeFileSync(path, JSON.stringify(config, null, '\t'));
}
console.log(`App apontando para ${url}${local ? ' (só para teste: não gere a versão da loja assim)' : ''}`);

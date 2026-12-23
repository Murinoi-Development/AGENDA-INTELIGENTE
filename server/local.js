// Assistente do painel na nossa GPU: Ollama pensa, faster-whisper ouve e Kokoro fala. Veja gpu/voz.py.
// A GPU liga quando a profissional chama e desliga sozinha depois da conversa.
import { fault, fromChat, plain, toChat } from './gratis.js';

const WARM_MS = 90_000;  // depois disso sem uso, a GPU pode já ter desligado
const START_MS = 280_000;

export function createLocal({ url, key, secret, fetcher = fetch, clock = Date.now }) {
  const self = { onStart: () => {} }; // a agenda guarda o que a GPU conta sobre si ao ligar
  let seen = -Infinity, waking = null, failed = '';
  async function call(path, body, ms) {
    let r, raw;
    try {
      r = await fetcher(url.replace(/\/$/, '') + path, { method: 'POST', signal: AbortSignal.timeout(ms),
        headers: { 'Modal-Key': key, 'Modal-Secret': secret, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      raw = await r.text();
    } catch (e) { r = { ok: false, status: 0 }; raw = e.message; }
    if (r.status === 400) throw fault('Não entendi esse áudio. Fale de novo.', { status: 400 });
    if (!r.ok) {
      seen = -Infinity; // pode estar reiniciando ou trocando de versão: quem chamou espera ficar pronta e repete
      console.error(`GPU ${path}: HTTP ${r.status} ${raw.slice(0, 200)}`);
      throw fault('A assistente está reiniciando.', { status: 503 });
    }
    seen = clock();
    return JSON.parse(raw);
  }
  const ready = () => clock() - seen < WARM_MS;
  return Object.assign(self, {
    ready,
    /** Liga a GPU sem segurar a tela: quem pede pergunta de novo até ficar pronta. */
    wake() {
      const error = failed; failed = '';
      if (!waking && !ready()) waking = call('/pronto', {}, START_MS).then((info) => { if (info.placa !== undefined) self.onStart(info); }).catch((e) => { console.error('GPU da assistente não ligou:', e.message); failed = 'A GPU da assistente não ligou. Tente de novo em instantes.'; }).finally(() => { waking = null; });
      if (error) throw Object.assign(new Error(error), { status: 502 });
      return ready();
    },
    hear: async (audio, words) => String((await call('/ouvir', { audio, palavras: words }, 15_000)).texto ?? '').trim(),
    speak: async (text) => (await call('/falar', { texto: text }, 15_000)).audio,
    create: async ({ system, tools, messages }) => fromChat((await call('/pensar', { messages: toChat(system, messages), tools: tools.map(plain), max_tokens: 700, temperature: 0.1 }, 60_000)).choices?.[0]),
  });
}

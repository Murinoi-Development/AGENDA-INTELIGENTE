// Voz para texto. No app usa o reconhecimento do celular; no navegador, o do próprio navegador.
const cap = window.Capacitor, native = !!cap?.isNativePlatform?.();
const Web = window.SpeechRecognition || window.webkitSpeechRecognition;
const plugin = (method, options = {}) => cap.nativePromise('SpeechRecognition', method, options);

export const canListen = native || !!Web;

/** Ouve uma fala. `onText` recebe o texto parcial. Resolve com o texto final, vazio se nada foi dito. */
export function listen(onText = () => {}) {
  let stop = () => {};
  const result = native ? (async () => {
    let { speechRecognition: ok } = await plugin('checkPermissions');
    if (ok !== 'granted') ({ speechRecognition: ok } = await plugin('requestPermissions'));
    if (ok !== 'granted') throw new Error('Permita o uso do microfone nas configurações do celular.');
    stop = () => plugin('stop').catch(() => {});
    const { matches } = await plugin('start', { language: 'pt-BR', maxResults: 1, partialResults: false, popup: false }).catch(() => ({}));
    return matches?.[0] ?? '';
  })() : new Promise((resolve, reject) => {
    const r = new Web();
    let text = '';
    Object.assign(r, { lang: 'pt-BR', interimResults: true, continuous: false, maxAlternatives: 1 });
    r.onresult = (e) => { text = [...e.results].map((x) => x[0].transcript).join(' ').trim(); onText(text); };
    r.onerror = (e) => { if (['not-allowed', 'service-not-allowed'].includes(e.error)) reject(new Error('Permita o uso do microfone no navegador.')); else if (e.error === 'network') reject(new Error('O reconhecimento de voz precisa de internet.')); };
    r.onend = () => resolve(text);
    stop = () => r.stop();
    r.start();
  });
  return { result, stop: () => stop() };
}

export const canSpeak = 'speechSynthesis' in window && !native;
export function speak(text) {
  if (!canSpeak || !text) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'pt-BR';
  u.voice = speechSynthesis.getVoices().find((v) => v.lang.replace('_', '-') === 'pt-BR') ?? null;
  speechSynthesis.speak(u);
}
export const hush = () => { if (canSpeak) speechSynthesis.cancel(); };

export const MIC = '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';

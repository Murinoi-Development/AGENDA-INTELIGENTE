// Botão Voltar do Android: fecha janelas, volta uma tela e, na primeira, só minimiza o app.
const cap = window.Capacitor;

/** `previous` volta uma tela e devolve true, ou false se já está na primeira. */
export function onBack(previous) {
  if (cap?.getPlatform?.() !== 'android') return;
  cap.nativeCallback('App', 'addListener', { eventName: 'backButton' }, () => {
    const open = document.querySelector('dialog[open]');
    if (open) open.close();
    else if (!previous()) cap.nativePromise('App', 'minimizeApp', {});
  });
}

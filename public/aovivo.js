// Conversa por voz de mãos livres. Percebe quando ela começa e termina de falar, manda o trecho para a nossa GPU e toca a resposta.
import { admin } from './painel.js';
import { norm } from './parse.js';

const IDLE = 60_000, LONGEST = 15 * 60_000, RATE = 16_000;
const START = 4, END = 20, BEFORE = 10, MAX = 700, LEAST = 8; // em pedaços de 40 ms
export const canLive = typeof AudioWorkletNode !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

/** Separa a fala do silêncio pelo volume, comparado com o barulho do ambiente. */
export function createEar(onStart, onEnd) {
  const levels = [];
  let loud = 0, quiet = 0, take = null, recent = [];
  return (block, busy) => {
    const level = Math.sqrt(block.reduce((s, v) => s + v * v, 0) / block.length);
    // Fala tem pausas e barulho constante, como secador, não: o ponto mais baixo dos últimos 3 segundos é o ruído do lugar.
    levels.push(level); if (levels.length > 75) levels.shift();
    const floor = Math.min(0.06, ...levels);
    // Enquanto a assistente fala, o som dela pode voltar pelo microfone: exige voz mais forte e por mais tempo.
    const speech = level > Math.max(0.01, floor * 3) * (busy ? 2.5 : 1);
    if (!take) {
      recent.push(block); if (recent.length > BEFORE + START * 3) recent.shift();
      loud = speech ? loud + 1 : 0;
      if (loud >= (busy ? START * 2.5 : START)) { take = recent; recent = []; quiet = 0; onStart(); }
      return;
    }
    take.push(block);
    quiet = speech ? 0 : quiet + 1;
    if (quiet < END && take.length < MAX) return;
    const said = take, spoken = said.length - quiet;
    take = null; loud = 0;
    onEnd(spoken - BEFORE >= LEAST ? said : null);
  };
}

/** Junta os pedaços em um WAV de 16 kHz, em base64. */
export function toWav(blocks, rate) {
  const all = new Float32Array(blocks.reduce((n, b) => n + b.length, 0)), step = rate / RATE, n = Math.floor(all.length / step);
  let at = 0; for (const b of blocks) { all.set(b, at); at += b.length; }
  const bytes = new Uint8Array(44 + n * 2), v = new DataView(bytes.buffer), put = (i, s) => [...s].forEach((c, k) => v.setUint8(i + k, c.charCodeAt(0)));
  put(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); put(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); put(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const from = Math.floor(i * step), to = Math.max(from + 1, Math.floor((i + 1) * step));
    let sum = 0; for (let k = from; k < to; k++) sum += all[k];
    v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sum / (to - from))) * 32767, true);
  }
  let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}

/** O microfone pegou a própria assistente? Compara o que ouviu com o que ela acabou de dizer. */
export function isEcho(heard, reply) {
  const a = norm(heard).match(/[a-z0-9]{3,}/g) ?? [], b = new Set(norm(reply).match(/[a-z0-9]{3,}/g));
  return a.length > 2 && a.filter((w) => b.has(w)).length / a.length > 0.75;
}

/** Divide a resposta em trechos curtos, para a fala começar logo. Frases longas quebram nas vírgulas. */
export function pieces(text) {
  return text.split(/(?<=[.!?…])\s+|\n+/).filter((s) => /[\p{L}\d]/u.test(s)).flatMap((s) => {
    if (s.length <= 80) return [s.trim()];
    return s.split(/(?<=[,;])\s+/).reduce((out, part) => {
      const now = out.at(-1);
      if (now && (now.length < 35 || now.length + part.length < 70)) out[out.length - 1] = `${now} ${part}`; else out.push(part);
      return out;
    }, []);
  });
}

/** `ui.state(nome)`: ligando, ouvindo, pensando, falando. `ui.said(texto)` trata a fala e devolve quando respondeu. `ui.end(aviso)`: acabou. */
export function startLive(ui) {
  const audio = new AudioContext(); // criado no toque do botão: o iPhone só deixa tocar som assim
  let mic, over = false, source = null, speaking = false, speech = 0, thinking = false, talking = false, last = Date.now(), reply = '', turn = 0;

  function stop(notice = '') {
    if (over) return;
    over = true; turn++;
    clearInterval(watch); hush();
    mic?.getTracks().forEach((t) => t.stop());
    audio.close().catch(() => {});
    ui.end(notice);
  }
  function hush() { speech++; speaking = false; if (source) { source.onended = null; try { source.stop(); } catch { /* já parou */ } source = null; } }
  const rest = () => { last = Date.now(); if (!over) ui.state('ouvindo'); };
  const began = Date.now(), watch = setInterval(() => {
    if (Date.now() - began > LONGEST) stop('A conversa chegou a 15 minutos. Toque para continuar em outra.');
    else if (thinking || talking || speaking) last = Date.now();
    else if (Date.now() - last > IDLE) stop('Desliguei por silêncio. Toque para conversar de novo.');
  }, 2000);

  const load = async (text) => {
    const { audio: wav } = await admin('/live/speak', 'POST', { text });
    return audio.decodeAudioData(Uint8Array.from(atob(wav), (c) => c.charCodeAt(0)).buffer);
  };
  const play = (sound) => new Promise((done) => {
    source = audio.createBufferSource(); source.buffer = sound; source.connect(audio.destination);
    source.onended = () => { source = null; done(); };
    source.start();
  });
  /** Fala com a voz da GPU. Devolve assim que o som começa; o resto dos trechos segue sozinho, até o fim ou ela interromper. */
  async function say(text) {
    const mine = turn, [first, ...others] = pieces(text.slice(0, 1500));
    if (!first) return;
    try {
      const sound = await load(first);
      if (over || mine !== turn) return;
      hush(); reply = text; speaking = true;
      const id = speech, going = () => !over && id === speech;
      ui.state('falando');
      (async () => {
        try {
          for (let now = sound, i = 0; now && going(); i++) {
            const next = others[i] && load(others[i]);
            next?.catch(() => {}); // tratado no await abaixo
            await play(now);
            now = going() && next ? await next : null;
          }
        } catch (e) { if (!over) console.warn('Voz:', e.message); }
        if (going()) { speaking = false; rest(); }
      })();
    } catch (e) { if (!over) console.warn('Voz:', e.message); }
  }

  /** Espera a GPU ligar, sem travar a tela. */
  async function ready() {
    for (const until = Date.now() + 285_000; !(await admin('/live/wake', 'POST', {})).ready;) {
      if (over) return;
      if (Date.now() > until) throw new Error('A GPU demorou demais para ligar. Tente de novo.');
      await new Promise((r) => { setTimeout(r, 1500); });
      last = Date.now();
    }
  }
  /** Pede à GPU. Se ela estiver reiniciando, avisa, espera e repete, para ela não precisar falar de novo. */
  async function ask(path, body) {
    try { return await admin(path, 'POST', body); } catch (e) {
      if (e.status !== 503 || over) throw e;
      ui.note('A assistente está reiniciando. Guardei o que você disse; um instante.'); ui.state('ligando');
      await ready();
      if (!over) ui.state('pensando');
      return admin(path, 'POST', body);
    }
  }

  async function heard(blocks, during) {
    talking = false;
    if (!blocks || over) { if (!thinking && !speaking) rest(); return; }
    const mine = ++turn;
    thinking = true; ui.state('pensando');
    try {
      const { text } = await ask('/live/hear', { audio: toWav(blocks, audio.sampleRate) });
      if (over || mine !== turn) return;
      if (text && !(during && isEcho(text, reply))) await ui.said(text);
    } catch (e) { if (!over) ui.note(e.message); } finally {
      if (mine === turn) { thinking = false; if (!speaking) rest(); }
    }
  }

  (async () => {
    ui.state('ligando');
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) { stop(e.name === 'NotAllowedError' ? 'Permita o uso do microfone para conversar.' : 'Não encontrei o microfone deste aparelho.'); return; }
    if (over) { mic.getTracks().forEach((t) => t.stop()); return; }
    try {
      await audio.resume();
      await audio.audioWorklet.addModule(new URL('./captura.js', import.meta.url));
      await ready();
      if (over) return;
      let during = false;
      const ear = createEar(() => { talking = true; during = speaking; hush(); if (!thinking) ui.state('ouvindo'); }, (blocks) => heard(blocks, during));
      const node = new AudioWorkletNode(audio, 'captura', { numberOfOutputs: 0 });
      // Enquanto ela pensa, não escuta: um pedido por vez, sem atropelar o anterior.
      node.port.onmessage = ({ data }) => { if (!over && !thinking) ear(data, speaking); };
      audio.createMediaStreamSource(mic).connect(node);
      rest();
    } catch (e) { stop(e.message); }
  })();
  return { stop, say };
}

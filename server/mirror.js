import { randomBytes } from 'node:crypto';

// Opções fechadas: a cliente escolhe, e só estes textos chegam ao modelo.
const L = (id, label, prompt) => ({ id, label, prompt });
export const LOOKS = {
  cut: { label: 'Corte', items: [
    L('chanel', 'Chanel', 'cut into a sleek chin-length bob'),
    L('longbob', 'Long bob', 'cut into a collarbone-length long bob'),
    L('camadas', 'Longo em camadas', 'long, past the shoulders, with soft face-framing layers'),
    L('franja', 'Franja cortininha', 'styled with soft curtain bangs, keeping the current length'),
    L('pixie', 'Pixie', 'cut into a short textured pixie cut'),
    L('degrade', 'Degradê', 'cut into a short clean low fade with natural texture on top'),
  ] },
  color: { label: 'Cor', items: [
    L('preto', 'Preto natural', 'dyed natural soft black'),
    L('chocolate', 'Castanho chocolate', 'dyed rich chocolate brown'),
    L('iluminado', 'Morena iluminada', 'brunette with subtle hand-painted caramel balayage highlights'),
    L('mel', 'Loiro mel', 'dyed warm honey blonde with a slightly darker natural root'),
    L('platinado', 'Loiro platinado', 'dyed cool platinum blonde with a soft shadow root'),
    L('cobre', 'Ruivo acobreado', 'dyed natural copper red'),
    L('grisalho', 'Grisalho', 'blended into an elegant natural silver grey'),
  ] },
  finish: { label: 'Finalização', items: [
    L('liso', 'Liso', 'smooth and straight'),
    L('ondas', 'Ondas', 'in loose natural waves'),
    L('cachos', 'Cachos definidos', 'in well-defined bouncy curls'),
    L('volume', 'Crespo com volume', 'in full voluminous natural coils'),
    L('coque', 'Coque baixo', 'gathered in an elegant low bun'),
  ] },
};
export const menu = () => Object.entries(LOOKS).map(([id, g]) => ({ id, label: g.label, items: g.items.map(({ id: i, label }) => ({ id: i, label })) }));

export function describe(choice) {
  const picked = Object.entries(LOOKS).flatMap(([k, g]) => {
    if (choice?.[k] == null) return [];
    return [g.items.find((i) => i.id === choice[k]) ?? null];
  });
  if (!picked.length || picked.includes(null)) return null;
  return {
    label: picked.map((p) => p.label).join(', '),
    prompt: `Edit only the hair of the person in this photo. The hair is now ${picked.map((p) => p.prompt).join(', ')}. `
      + 'Realistic salon result: individual strands, natural hairline and roots, believable volume and shine that match the existing light. '
      + 'Keep the same person, face, expression, skin, makeup, clothing, pose, framing and background exactly unchanged. Unretouched photograph.',
  };
}

const KEEP_MS = 15 * 60_000;   // tudo some em até 15 minutos
const LEASE_MS = 120_000;      // GPU que não responde perde o pedido
const ONLINE_MS = 45_000;
const MAX_JOBS = 12;
const CONTACT_MS = 5 * 60_000; // GPU chamada que não aparece
const REWAKE_MS = 150_000;

/** Fila apenas em memória: nenhuma foto vai para disco, banco ou backup. */
export function createMirror(clock = Date.now, wake = null) {
  const jobs = new Map();
  let seen = -Infinity, called = -Infinity, day = '', count = 0;

  function sweep() {
    const t = clock();
    for (const [id, j] of jobs) {
      if (t - j.created > KEEP_MS) jobs.delete(id);
      else if (j.status === 'running' && t - j.taken > LEASE_MS) {
        if (j.tries >= 2) Object.assign(j, { status: 'failed', photo: null, error: 'A simulação demorou demais. Tente de novo.' });
        else j.status = 'waiting';
      } else if (j.status === 'waiting' && t - j.created > CONTACT_MS && seen < j.created) {
        Object.assign(j, { status: 'failed', photo: null, error: 'O espelho não respondeu. Tente mais tarde.' });
      }
    }
  }
  /** Liga a GPU sob demanda se há pedido e ninguém trabalhando. A chamada não leva foto. */
  function call() {
    if (!wake) return;
    const t = clock(), all = [...jobs.values()];
    if (!all.some((j) => j.status === 'waiting') || all.some((j) => j.status === 'running')) return;
    if (t - seen < 10_000 || (t - called < REWAKE_MS && seen < called)) return;
    called = t;
    wake().catch((e) => {
      console.error('GPU não acordou:', e.message);
      for (const j of jobs.values()) if (j.status === 'waiting') Object.assign(j, { status: 'failed', photo: null, error: 'O espelho não respondeu. Tente mais tarde.' });
    });
  }
  return {
    sweep,
    online: () => clock() - seen < ONLINE_MS,
    usedToday: (today) => (day === today ? count : 0),
    full: () => { sweep(); return [...jobs.values()].filter((j) => j.photo).length >= MAX_JOBS; },
    add(photo, look, today) {
      if (day !== today) { day = today; count = 0; }
      count++;
      const id = randomBytes(24).toString('base64url');
      jobs.set(id, { photo, prompt: look.prompt, label: look.label, status: 'waiting', tries: 0, created: clock() });
      call();
      return id;
    },
    view(id) {
      sweep(); call();
      const j = jobs.get(id);
      if (!j) return null;
      const ahead = j.status === 'waiting' ? [...jobs.values()].filter((o) => o.photo && o.created < j.created).length : 0;
      return { status: j.status, ahead, warming: j.status === 'waiting' && clock() - seen > ONLINE_MS, image: j.image, error: j.error, label: j.label };
    },
    remove: (id) => jobs.delete(id),
    take() {
      seen = clock(); sweep();
      for (const [id, j] of jobs) if (j.status === 'waiting') {
        Object.assign(j, { status: 'running', taken: clock(), tries: j.tries + 1 });
        return { id, image: j.photo, prompt: j.prompt };
      }
      return {};
    },
    finish(id, { image, error }) {
      seen = clock();
      const j = jobs.get(id);
      if (!j || j.status !== 'running') return; // apagado pela cliente ou expirado
      // A foto original é descartada assim que a simulação termina.
      Object.assign(j, image ? { status: 'done', image } : { status: 'failed', error }, { photo: null });
    },
  };
}

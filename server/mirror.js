import { randomBytes } from 'node:crypto';

const KEEP_MS = 15 * 60_000;   // tudo some em até 15 minutos
const LEASE_MS = 600_000;      // GPU que não responde perde o pedido
const ONLINE_MS = 45_000;
const MAX_JOBS = 12;
const CONTACT_MS = 10 * 60_000; // GPU chamada que não aparece; ligar do zero leva minutos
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
        if (j.tries >= 2) Object.assign(j, { status: 'failed', photos: null, error: 'A simulação demorou demais. Tente de novo.' });
        else j.status = 'waiting';
      } else if (j.status === 'waiting' && t - j.created > CONTACT_MS && seen < j.created) {
        Object.assign(j, { status: 'failed', photos: null, error: 'O espelho não respondeu. Tente mais tarde.' });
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
      for (const j of jobs.values()) if (j.status === 'waiting') Object.assign(j, { status: 'failed', photos: null, error: 'O espelho não respondeu. Tente mais tarde.' });
    });
  }
  return {
    sweep,
    busy: () => { sweep(); return [...jobs.values()].filter((j) => j.photos).length; },
    online: () => clock() - seen < ONLINE_MS,
    usedToday: (today) => (day === today ? count : 0),
    full: () => { sweep(); return [...jobs.values()].filter((j) => j.photos).length >= MAX_JOBS; },
    add(photos, today) {
      if (day !== today) { day = today; count = 0; }
      count++;
      const id = randomBytes(24).toString('base64url');
      jobs.set(id, { photos, status: 'waiting', tries: 0, created: clock() });
      call();
      return id;
    },
    view(id) {
      sweep(); call();
      const j = jobs.get(id);
      if (!j) return null;
      const ahead = j.status === 'waiting' ? [...jobs.values()].filter((o) => o.photos && o.created < j.created).length : 0;
      return { status: j.status, ahead, warming: j.status === 'waiting' && ![...jobs.values()].some((o) => o.status === 'running') && clock() - seen > ONLINE_MS, images: j.images, error: j.error };
    },
    remove: (id) => jobs.delete(id),
    take() {
      seen = clock(); sweep();
      for (const [id, j] of jobs) if (j.status === 'waiting') {
        Object.assign(j, { status: 'running', taken: clock(), tries: j.tries + 1 });
        return { id, ...j.photos };
      }
      return {};
    },
    finish(id, { images, error }) {
      seen = clock();
      const j = jobs.get(id);
      if (!j?.photos) return; // apagado pela cliente, expirado ou já entregue; resultado atrasado ainda vale
      // As fotos enviadas são descartadas assim que a simulação termina.
      Object.assign(j, images ? { status: 'done', images } : { status: 'failed', error }, { photos: null });
    },
  };
}

import { toMin, toHHMM } from './time.js';

/**
 * Horários livres de um dia.
 * windows: [["09:00","12:00"], ...]  busy: [[inícioMin, fimMin], ...]
 * `best` marca horários que encostam em outro compromisso (ou na borda do expediente)
 * sem deixar um buraco pequeno demais para o serviço mais curto.
 */
export function daySlots({ windows, busy, duration, step = 30, minStart = 0, shortest = duration }) {
  const slots = new Map();
  for (const [open, close] of windows) {
    let cursor = toMin(open);
    const end = toMin(close);
    const free = [];
    for (const [b0, b1] of [...busy].sort((a, b) => a[0] - b[0])) {
      if (b1 <= cursor || b0 >= end) continue;
      if (b0 > cursor) free.push([cursor, b0]);
      cursor = Math.max(cursor, b1);
    }
    if (cursor < end) free.push([cursor, end]);

    for (const [f0, f1] of free) {
      // Além da grade fixa, oferece o encaixe exato no começo e no fim do espaço livre.
      const starts = new Set([f0, f1 - duration]);
      for (let t = Math.ceil(f0 / step) * step; t + duration <= f1; t += step) starts.add(t);
      for (const t of starts) {
        if (t < f0 || t < minStart || t + duration > f1) continue;
        const before = t - f0;
        const after = f1 - t - duration;
        const usable = (gap) => gap === 0 || gap >= shortest;
        slots.set(t, (before === 0 || after === 0) && usable(before) && usable(after));
      }
    }
  }
  return [...slots].sort((a, b) => a[0] - b[0]).map(([t, best]) => ({ time: toHHMM(t), best }));
}

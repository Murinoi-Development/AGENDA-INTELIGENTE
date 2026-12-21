// Entende pedidos em português ("sexta à tarde", "amanhã 14h30") sem nenhum serviço pago.
export const norm = (s) => [...s.normalize('NFC')]
  .map((c) => c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().slice(0, c.length) || ' ').join('');

const DAYS = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];
const PERIODS = { manha: ['00:00', '12:00'], tarde: ['12:00', '18:00'], noite: ['18:00', '24:00'] };
const iso = (d) => d.toISOString().slice(0, 10);
export const plusDays = (date, n) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
export const dow = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** Devolve { date?, weekday?, from?, period?, time?, rest } — `rest` é o texto não reconhecido. */
export function parseWhen(input, today) {
  let raw = input.normalize('NFC');
  let s = norm(raw);
  const out = {};
  const take = (re) => {
    const m = re.exec(s);
    if (!m) return null;
    const blank = ' '.repeat(m[0].length);
    s = s.slice(0, m.index) + blank + s.slice(m.index + m[0].length);
    raw = raw.slice(0, m.index) + blank + raw.slice(m.index + m[0].length);
    return m;
  };
  const valid = (y, m, d) => {
    const x = new Date(Date.UTC(y, m - 1, d, 12));
    return x.getUTCMonth() === m - 1 && x.getUTCDate() === d ? iso(x) : null;
  };
  let m;
  if (take(/\bdepois de amanha\b/)) out.date = plusDays(today, 2);
  else if (take(/\bamanha\b/)) out.date = plusDays(today, 1);
  else if (take(/\bhoje\b/)) out.date = today;
  else if ((m = take(/\b(?:dia )?(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/))) {
    const y = +(m[3] || today.slice(0, 4));
    let d = valid(y, +m[2], +m[1]);
    if (d && !m[3] && d < today) d = valid(y + 1, +m[2], +m[1]);
    if (d) out.date = d;
  } else if ((m = take(/\bdia (\d{1,2})\b/))) {
    let [y, mo] = today.split('-').map(Number);
    for (let i = 0; i < 12 && !out.date; i++) {
      const d = valid(y, mo, +m[1]);
      if (d && d >= today) out.date = d;
      if (++mo > 12) { mo = 1; y++; }
    }
  }
  if (take(/\b(?:na )?(?:semana que vem|proxima semana)\b/)) out.from = plusDays(today, ((8 - dow(today)) % 7) || 7);
  if ((m = take(new RegExp(`\\b(?:na |no |proxim[ao] )?(${DAYS.join('|')})(?:[- ]feira)?\\b`)))) out.weekday = DAYS.indexOf(m[1]);
  if ((m = take(/\b(?:as |a )?([01]?\d|2[0-3])(?:h|:)([0-5]\d)?\b/) || take(/\bas ([01]?\d|2[0-3])()\b/)))
    out.time = `${m[1].padStart(2, '0')}:${m[2] || '00'}`;
  if ((m = take(/\b(?:de |a |da |pela |na )?(manha|tarde|noite)\b/))) out.period = PERIODS[m[1]];
  if (out.time && out.period && out.time < '12:00' && out.period !== PERIODS.manha)
    out.time = `${String(+out.time.slice(0, 2) + 12).padStart(2, '0')}${out.time.slice(2)}`;
  out.rest = raw.replace(/\s+/g, ' ').trim();
  return out;
}

export const understood = (w) => w.date || w.weekday !== undefined || w.from || w.period || w.time;

/** O horário local "AAAA-MM-DDTHH:MM" atende ao pedido? */
export function matches(w, start) {
  const [date, time] = start.split('T');
  return (!w.date || w.date === date)
    && (w.weekday === undefined || w.date || dow(date) === w.weekday)
    && (!w.from || (date >= w.from && date < plusDays(w.from, 7)))
    && (!w.time || w.time === time)
    && (!w.period || w.time || (time >= w.period[0] && time < w.period[1]));
}

/** Data concreta do pedido, para o agendamento rápido do painel. */
export function resolveDate(w, today) {
  if (w.date) return w.date;
  if (w.weekday === undefined) return w.from || null;
  const base = w.from || plusDays(today, 1);
  return plusDays(base, (w.weekday - dow(base) + 7) % 7);
}

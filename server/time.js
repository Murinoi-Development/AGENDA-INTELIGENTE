// Horários são guardados como hora local do consultório: "AAAA-MM-DDTHH:MM".
export const TZ = process.env.TIMEZONE || 'America/Sao_Paulo';

export const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
export const toHHMM = (min) =>
  `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export function localNow(d = new Date()) {
  return d.toLocaleString('sv-SE', { timeZone: TZ }).slice(0, 16).replace(' ', 'T');
}
export function addDays(date, n) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();

export function addMinutes(local, n) {
  return new Date(Date.parse(`${local}:00Z`) + n * 60000).toISOString().slice(0, 16);
}
export const isDate = (s) =>
  typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) &&
  !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
export const isTime = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
export const isLocal = (s) =>
  typeof s === 'string' && s.length === 16 && s[10] === 'T' && isDate(s.slice(0, 10)) && isTime(s.slice(11));

// Hora local -> instante UTC, respeitando o fuso configurado.
export function toUTC(local) {
  const guess = Date.parse(`${local}:00Z`);
  const offset = Date.parse(`${localNow(new Date(guess))}:00Z`) - guess;
  return new Date(guess - offset);
}

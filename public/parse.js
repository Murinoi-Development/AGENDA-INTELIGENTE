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

// Jeitos comuns de pedir, ligados à palavra que costuma estar no nome do procedimento.
const SAME = { cortar: 'corte', aparar: 'corte', pintar: 'coloracao', tintura: 'coloracao', tinta: 'coloracao', colorir: 'coloracao', escovar: 'escova', mechas: 'luzes', alisar: 'alisamento', hidratar: 'hidratacao' };
const FILLER = new Set('para pra com de do da e as os no na um uma o a eu quero queria gostaria marcar agendar fazer cabelo por favor'.split(' '));

/**
 * Encontra procedimentos e comprimento do cabelo no texto.
 * services: ids certos. maybe: ids possíveis quando a palavra serve para mais de um. rest: o que sobrou.
 */
export function findServices(text, services, sizes = []) {
  const typed = norm(text).split(/[^a-z0-9]+/).filter(Boolean);
  const same = (a, b) => a === b || SAME[a] === b || (a.length >= 6 && b.length >= 6 && a.slice(0, 6) === b.slice(0, 6)) || a === `${b}s` || b === `${a}s`;
  const used = new Set();
  const list = services.map((s) => {
    const name = norm(s.name).split(/[^a-z0-9]+/).filter((w) => w.length > 3);
    const hits = name.filter((n) => typed.some((t) => same(t, n)));
    return { id: s.id, name, hits, full: name.length > 0 && hits.length === name.length };
  }).filter((x) => x.hits.length);
  // "Escova progressiva" vence "Escova" quando as duas palavras aparecem.
  const full = list.filter((x) => x.full && !list.some((o) => o !== x && o.full && o.name.length > x.name.length && x.name.every((n) => o.name.includes(n))));
  const covered = new Set(full.flatMap((x) => x.name));
  const partial = list.filter((x) => !x.full && x.hits.some((h) => !covered.has(h)));
  const sure = partial.filter((x) => x.hits.some((h) => !covered.has(h) && partial.every((o) => o === x || !o.hits.includes(h))));
  const known = new Set([...covered, ...sure.flatMap((x) => x.hits)]);
  const maybe = partial.filter((x) => !sure.includes(x) && x.hits.some((h) => !known.has(h)));
  // Na ordem em que a pessoa escreveu.
  const place = (x) => Math.min(...x.hits.map((h) => typed.findIndex((t) => same(t, h))));
  const chosen = [...full, ...sure].sort((a, b) => place(a) - place(b));
  for (const x of [...chosen, ...maybe]) for (const h of x.hits) for (const t of typed) if (same(t, h)) used.add(t);
  const plain = ` ${typed.join(' ')} `;
  const size = [...sizes].sort((a, b) => b.name.length - a.name.length).find((z) => plain.includes(` ${norm(z.name)} `))?.name ?? '';
  if (size) norm(size).split(' ').forEach((x) => used.add(x));
  const rest = text.normalize('NFC').split(/\s+/).filter((x) => !used.has(norm(x).replace(/[^a-z0-9]/g, ''))).join(' ');
  return { services: chosen.map((x) => x.id), maybe: maybe.map((x) => x.id), size, rest };
}
/** Tira palavras de ligação, para sobrar só o nome da cliente. */
export const onlyName = (text) => text.split(/\s+/).filter((x) => x && !FILLER.has(norm(x))).join(' ');

// Resposta aos cartões na tela. Só vale quando a frase inteira é um sim (ou um não): "sim, pode confirmar o agendamento" confirma; "sim, mas muda para as três" é outro pedido.
const AGREE = /^(sim|confirm(a|ar|o|ado|e|ada)|pode|isso|ok|okay|certo|certinho|manda|fechado|salva|beleza|claro|perfeito|uhum|aham)$/;
const AROUND = /^(ser|mesmo|ver|ai|tudo|por|favor|e|o|a|os|as|esse|essa|este|esta|ta|eu|agora|ja|obrigad[oa]|marcar|agendar|bloquear|salvar|enviar|agendamento|horario|bloqueio|orcamento|pedido|mensagem|comando)$/;
const REFUSE = /^(nao|cancela|descarta|descartar|deixa|esquece)$/, AROUND_NO = /^(pra|para|la|isso|quero|por|favor|obrigad[oa]|o|a|esse|essa|tudo)$/;
const only = (text, main, around) => { const said = norm(text), w = said.match(/[a-z]+/g) ?? []; return !/\d/.test(said) && w.some((x) => main.test(x)) && w.every((x) => main.test(x) || around.test(x)); };
export const saysYes = (text) => only(text, AGREE, AROUND);
export const saysNo = (text) => only(text, REFUSE, AROUND_NO);

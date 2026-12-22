import { parseWhen, understood, matches, resolveDate, findServices, norm, dow, plusDays } from '../public/parse.js';
import { quote } from '../public/pricing.js';
import { isDate, isTime, isLocal } from './time.js';

// Atendente virtual: entende o pedido, consulta a agenda e responde só com o que é fato.
// Não guarda conversa. O estado vai e volta com a tela, e toda ação é validada de novo pela agenda.

const DAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const money = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const length = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`);
const dayName = (d) => `${DAYS[dow(d)]}, ${d.slice(8)}/${d.slice(5, 7)}`;
const when = (start) => `${dayName(start.slice(0, 10))}, às ${start.slice(11)}`;
const first = (name) => name.split(/\s+/)[0];
const join = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} e ${list.at(-1)}`);
const spread = (list, n) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.round((i * (list.length - 1)) / (n - 1))]));

// ---------- perguntas que a profissional ensinou ----------
const STOP = new Set('que qual quais como com para pra por uma uns umas dos das nos nas voce voces tem ter sao ser esta isso esse essa meu minha seu sua aqui posso pode quero queria gostaria saber sobre fazer faz mais muito algum alguma quando onde quanto'.split(' '));
const words = (s) => norm(s).split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w));
const alike = (a, b) => a === b || (Math.min(a.length, b.length) >= 5 && a.slice(0, 5) === b.slice(0, 5)) || a === `${b}s` || b === `${a}s`;
export function findAnswer(text, faq) {
  const asked = words(text);
  if (!asked.length) return null;
  let best = null, top = 0;
  for (const item of faq) for (const phrase of item.phrases) {
    const known = words(phrase);
    const hit = known.filter((k) => asked.some((a) => alike(a, k))).length;
    // Precisa cobrir boa parte da pergunta ensinada e também do que a cliente escreveu.
    const score = known.length ? (hit / known.length) * 0.6 + (Math.min(hit, asked.length) / asked.length) * 0.4 : 0;
    if (hit / known.length >= 0.6 && score > top && score >= 0.55) { top = score; best = item; }
  }
  return best?.answer ?? null;
}

const INTENTS = {
  urgent: /\b(falta de ar|inchad[oa]|inchou|inchaco|queimou|queimadura|queimando|ardendo muito|sangr\w*|bolhas?|reacao alergica)\b/,
  health: /\b(alergi\w*|gravida|gestante|gravidez|amament\w*|ferid\w*|coceira|dermatite|psoriase|caspa|queda|calvicie|alopecia|remedio|quimioterapia|dor|doendo)\b/,
  human: /\b(atendente|humano|pessoa de verdade|falar com (a|o|alguem|uma pessoa|voces)|ligar|telefone de voces|whatsapp de voces)\b/,
  cancel: /\b(cancel\w*|desmarc\w*)\b/,
  move: /\b(remarc\w*|reagend\w*|adiar|antecipar|(trocar|mudar|alterar)( \w+){0,3} (horario|hora|dia|data|agendamento))\b/,
  mine: /\b(meus? (horarios?|agendamentos?)|minha hora|que horas (e|esta|ficou) (o )?meu|(ja )?tenho (algo|horario) marcado)\b/,
  price: /\b(precos?|valor(es)?|quanto (custa|e|fica|sai|ta|cobra\w*)|custa\w*|tabela|cobra\w*)\b/,
  duration: /\b(demora\w*|quanto tempo|duracao|leva quanto|dura)\b/,
  hours: /\b(abrem?|aberto|fecham?|funciona\w*|expediente|horarios? de (atendimento|funcionamento)|que dias|quais dias|atendem? (aos?|de|no|na|em))\b/,
  address: /\b(enderecos?|onde (fica|e|voces)|localizacao|como (chego|chegar)|qual o local|mapa)\b/,
  mirror: /\b(simul\w*|espelho|como (eu )?(ficaria|ficaria em mim|vou ficar)|ver em mim)\b/,
  list: /\b((quais|que) (sao )?(os )?(servicos|procedimentos|tratamentos)|o que (voces )?(fazem|oferecem)|cardapio|lista de)\b/,
  book: /\b(agend\w*|marc(ar|o)|reserv\w*|vagas?|horarios?|disponi\w*|encaix\w*)\b/,
};
const YES = /^(sim|s|isso|pode( ser)?|confirm\w*|ok|okay|certo|claro|perfeito|fechado|quero|beleza|combinado|esse mesmo|essa mesma)\b/;
const NO = /^(nao|n|negativo|outro|outra|prefiro outro)\b/;
const HELLO = /^\s*(oi+e?|ol[áa]|opa|e a[íi]|bom dia|boa tarde|boa noite|tudo (bem|bom)|hey|hello)(?![\p{L}])[\s,.!?]*/iu;

/** Mensagens que não vão para a IA: vazias, emergência, contato pedido e a resposta a uma confirmação. */
export function byRules(text, state) {
  const q = norm(String(text ?? '').trim()), step = state?.step;
  return !q || INTENTS.urgent.test(q) || (step === 'contact' && /\d{4}/.test(q) && !q.includes('?'))
    || (step === 'confirm' && q.length < 25 && (YES.test(q) || /^(nao|n)$/.test(q)) && !/\b(outr[oa]|mud\w*|troc\w*|mas)\b/.test(q));
}

function clean(s, info) {
  s = s && typeof s === 'object' ? s : {};
  const w = s.wish && typeof s.wish === 'object' ? s.wish : {};
  const wish = {};
  if (isDate(w.date)) wish.date = w.date;
  if (isDate(w.from)) wish.from = w.from;
  if (Number.isInteger(w.weekday) && w.weekday >= 0 && w.weekday < 7) wish.weekday = w.weekday;
  if (isTime(w.time)) wish.time = w.time;
  if (Array.isArray(w.period) && w.period.length === 2 && w.period.every((x) => typeof x === 'string' && /^\d\d:\d\d$/.test(x))) wish.period = w.period;
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  return {
    mode: ['book', 'move', 'cancel'].includes(s.mode) ? s.mode : '', step: str(s.step, 12), wish,
    services: Array.isArray(s.services) ? [...new Set(s.services)].filter((id) => info.services.some((x) => x.id === id)).slice(0, 8) : [],
    ready: s.ready === true, size: info.sizes.some((x) => x.name === s.size) ? s.size : '', start: isLocal(s.start) ? s.start : '',
    target: str(s.target, 64), name: str(s.name, 80), phone: str(s.phone, 11).replace(/\D/g, ''), page: Number.isInteger(s.page) && s.page > 0 && s.page < 50 ? s.page : 0,
  };
}

/**
 * agenda: { today, info(), faq, days(pedido), book(dados), move(token, start), cancel(token), booking(token), missed(texto) }
 * Devolve { messages, options: [{ label, value }], state, booked?, link? }.
 */
export function talk({ text = '', value = '', state, tokens = [], me = null }, agenda) {
  const info = agenda.info(), today = agenda.today, b = info.business;
  const s = clean(state, info);
  const messages = [], extra = {};
  const say = (...m) => messages.push(...m);
  const services = () => s.services.map((id) => info.services.find((x) => x.id === id));
  const names = () => join(services().map((x) => x.name));
  const sized = () => info.sizes.length > 0 && services().some((x) => x.sized);
  const total = () => quote(services(), sized() ? info.sizes.find((x) => x.name === s.size) : undefined);
  const reset = (mode = '') => Object.assign(s, { mode, step: '', wish: {}, services: [], ready: false, size: '', start: '', target: '', page: 0 });
  const human = () => {
    if (b.phone) extra.link = { label: 'Falar no WhatsApp', phone: b.phone, text: `Olá! Vim pelo site${s.services.length ? ` e tenho interesse em ${names()}` : ''}.` };
    else if (b.instagram) extra.link = { label: 'Falar no Instagram', instagram: b.instagram };
    return !!extra.link;
  };
  const upcoming = () => [...new Set(tokens)].flatMap((t) => { try { return [agenda.booking(t)]; } catch { return []; } })
    .filter((a) => ['scheduled', 'confirmed'].includes(a.status) && a.start > agenda.now).sort((x, y) => x.start.localeCompare(y.start));
  const priceOf = (x) => (x.price_cents == null ? 'valor a combinar' : `${x.sized && info.sizes.length ? 'a partir de ' : ''}${money(x.price_cents)}`);
  const done = (options = []) => ({ messages, options, state: s, ...extra });
  const menu = () => [{ label: 'Agendar', value: 'book' }, { label: 'Ver preços', value: 'prices' }, ...(tokens.length ? [{ label: 'Meu horário', value: 'mine' }] : []),
    ...(info.mirror ? [{ label: 'Simular meu cabelo', value: 'go:mirror' }] : [])];

  // ---------- o que falta para concluir ----------
  function offer() {
    let days;
    try { days = agenda.days(s.mode === 'move' ? { booking: s.target } : { services: s.services, size: sized() ? s.size : '' }); } catch (e) { if (!e.status) throw e; say(e.message); reset(); return menu(); }
    const all = days.flatMap((d) => d.slots.map((x) => ({ start: `${d.date}T${x.time}`, best: x.best })));
    if (!all.length) {
      say('A agenda está cheia nos próximos dias. Posso pôr você na lista de espera.');
      return s.mode === 'move' ? [] : [{ label: 'Entrar na lista de espera', value: 'go:wait' }];
    }
    const asked = understood(s.wish), { time, ...loose } = s.wish;
    let fit = asked ? all.filter((x) => matches(s.wish, x.start)) : all;
    if (time && fit.length && !s.page) {
      // Hora exata livre: já propõe, sem fazer a pessoa escolher de novo.
      if (s.wish.date || s.wish.weekday !== undefined || fit.length === 1) { s.start = fit[0].start; return ask(); }
    } else if (time) {
      const near = all.filter((x) => matches(loose, x.start)).sort((x, y) => gap(x.start, time) - gap(y.start, time));
      if (near.length) { const day = near[0].start.slice(0, 10); fit = near.filter((x) => x.start.startsWith(day)).slice(0, 4).sort((x, y) => x.start.localeCompare(y.start)); say(`Às ${time} não tenho. O mais perto disso, ${dayName(day)}:`); return slots(fit, all.length); }
    }
    if (!fit.length) {
      const day = resolveDate(s.wish, today);
      const later = day ? all.filter((x) => x.start >= day) : all;
      say(`Não tenho horário livre ${day ? `${dayName(day)}${s.wish.period ? ' nesse período' : ''}` : 'para esse pedido'}. Os próximos são:`);
      return slots(perDay(later.length ? later : all, s.page), all.length);
    }
    const oneDay = new Set(fit.map((x) => x.start.slice(0, 10))).size === 1 || s.wish.date || (s.wish.weekday !== undefined && !s.page);
    if (oneDay) {
      const day = fit[0].start.slice(0, 10), list = fit.filter((x) => x.start.startsWith(day));
      say(`Tenho estes horários ${dayName(day)}:`);
      return slots(spread(list, 6), all.length);
    }
    say(asked ? 'Encontrei estes horários:' : 'Que dia fica bom? Pode escrever do seu jeito, como “sexta à tarde”. Algumas sugestões:');
    return slots(perDay(fit, s.page), all.length);
  }
  const gap = (start, time) => Math.abs((+start.slice(11, 13) - +time.slice(0, 2)) * 60 + +start.slice(14) - +time.slice(3));
  /** Um bom horário por dia, alternando começo e fim do dia. */
  function perDay(list, page) {
    const byDay = new Map();
    for (const x of list) byDay.set(x.start.slice(0, 10), [...(byDay.get(x.start.slice(0, 10)) ?? []), x]);
    const groups = [...byDay.values()], from = groups.length > page * 4 ? page * 4 : (s.page = 0);
    return groups.slice(from, from + 4).map((g, i) => { const best = g.filter((x) => x.best); return (best.length ? best : g).at(i % 2 ? -1 : 0); });
  }
  const oneDate = (list) => list.length > 1 && list.every((x) => x.start.slice(0, 10) === list[0].start.slice(0, 10));
  const slots = (list, n) => [...list.map((x) => ({ label: oneDate(list) ? x.start.slice(11) : `${DAYS[dow(x.start.slice(0, 10))].slice(0, 3)} ${x.start.slice(8, 10)}/${x.start.slice(5, 7)}, ${x.start.slice(11)}`, value: `slot:${x.start}` })),
    ...(n > list.length ? [{ label: 'Outros dias', value: 'more' }] : [])];

  function ask() {
    if (s.mode === 'move' || s.mode === 'cancel') {
      const list = upcoming();
      if (!list.some((a) => a.token === s.target)) s.target = list.length === 1 ? list[0].token : '';
      if (!list.length) {
        const verb = s.mode === 'move' ? 'remarcar' : 'cancelar';
        reset();
        say(`Não encontrei horário marcado neste aparelho para ${verb}.${human() ? ' Fale com a equipe, que resolve para você.' : ''}`);
        return menu();
      }
      s.step = 'target';
      if (!s.target) { say(`Qual horário você quer ${s.mode === 'move' ? 'trocar' : 'cancelar'}?`); return list.map((a) => ({ label: `${a.service}, ${when(a.start)}`, value: `target:${a.token}` })); }
      const a = list.find((x) => x.token === s.target);
      if (s.mode === 'move' && !s.start) { s.step = 'when'; if (!messages.length) say(`Vamos trocar ${a.service}, ${when(a.start)}.`); return offer(); }
      s.step = 'confirm';
      say(s.mode === 'move' ? `Trocar de ${when(a.start)} para ${when(s.start)}. Confirma?` : `Cancelar ${a.service}, ${when(a.start)}? O horário será liberado para outra pessoa.`);
      return s.mode === 'move' ? [{ label: 'Confirmar troca', value: 'yes' }, { label: 'Outro horário', value: 'time' }] : [{ label: 'Sim, cancelar', value: 'yes' }, { label: 'Manter horário', value: 'stop' }, { label: 'Trocar de dia', value: 'move' }];
    }
    if (!info.services.length) { reset(); say(`A agenda online está fechada no momento.${human() ? ' Fale com a equipe.' : ''}`); return []; }
    if (!s.services.length) {
      s.step = 'service'; say('O que você gostaria de fazer?');
      return info.services.slice(0, 12).map((x) => ({ label: x.name, value: `svc:${x.id}` }));
    }
    if (sized() && !s.size) {
      s.step = 'size'; say(`Qual o comprimento do seu cabelo hoje? Isso muda o tempo e o valor de ${join(services().filter((x) => x.sized).map((x) => x.name))}.`);
      return info.sizes.map((x) => ({ label: x.name, value: `size:${x.name}` }));
    }
    if (!s.start) { s.step = 'when'; return offer(); }
    if (!s.name || !s.phone) {
      s.step = 'contact';
      if (!s.name && !s.phone) say(`${when(s.start)[0].toUpperCase()}${when(s.start).slice(1)} está livre. Para reservar, me diga seu nome e WhatsApp com DDD.`);
      else say(s.name ? `Certo, ${first(s.name)}. Agora seu WhatsApp com DDD.` : 'E o seu nome?');
      return me?.name && me?.phone && !s.name && !s.phone ? [{ label: `Usar ${first(me.name)}, final ${me.phone.replace(/\D/g, '').slice(-4)}`, value: 'me' }] : [];
    }
    s.step = 'confirm';
    const q = total();
    say(`${names()}${s.size && sized() ? `, cabelo ${s.size.toLowerCase()}` : ''}\n${when(s.start)}\n${length(q.duration)}, ${q.price_cents == null ? 'valor a combinar' : money(q.price_cents)}\nEm nome de ${s.name}`,
      'Posso reservar? Ao confirmar, você autoriza o uso do seu nome e WhatsApp para este agendamento e o contato sobre ele.');
    return [{ label: 'Confirmar', value: 'yes' }, { label: 'Outro horário', value: 'time' }, { label: 'Outro procedimento', value: 'service' }];
  }

  function confirm() {
    const { mode } = s;
    try {
      if (mode === 'book') {
        const a = agenda.book({ services: s.services, size: sized() ? s.size : '', start: s.start, name: s.name, phone: s.phone, note: '', consent: true });
        say(`Pronto, ${first(s.name)}! Reservei ${a.service}, ${when(a.start)}.${b.address ? ` Endereço: ${b.address}.` : ''}`, 'A confirmação será enviada pelo WhatsApp.');
        extra.booked = a.token;
      } else if (mode === 'move') {
        const a = agenda.move(s.target, s.start);
        say(`Trocado! Seu novo horário é ${when(a.start)}.`); extra.booked = a.token;
      } else {
        const a = agenda.cancel(s.target);
        say(`Horário de ${when(a.start)} cancelado. Se quiser voltar, é só me chamar.`); extra.booked = a.token;
      }
    } catch (e) {
      if (!e.status) throw e;
      say(e.message);
      if (e.status === 409 && mode !== 'cancel' && !/limite/i.test(e.message)) { s.start = ''; s.wish.time = undefined; return ask(); }
      human(); reset();
      return menu();
    }
    reset();
    return [{ label: 'Ver meu horário', value: 'go:done' }];
  }

  // ---------- respostas ----------
  function hoursText(w) {
    const line = (d) => (info.hours[d]?.length ? info.hours[d].map((x) => `das ${x[0]} às ${x[1]}`).join(' e ') : 'fechado');
    const date = resolveDate(w, today);
    if (date) return `${dayName(date)[0].toUpperCase()}${dayName(date).slice(1)}: ${line(dow(date))}. Folgas e horários já ocupados aparecem ao agendar.`;
    const groups = [];
    for (const d of [1, 2, 3, 4, 5, 6, 0]) { const t = line(d), g = groups.at(-1); if (g?.t === t) g.to = d; else groups.push({ from: d, to: d, t }); }
    return `Atendemos:\n${groups.map((g) => `${g.from === g.to ? DAYS[g.from] : `${DAYS[g.from]} a ${DAYS[g.to]}`}: ${g.t}`).join('\n')}`;
  }
  function priceText(list) {
    return list.map((x) => {
      if (!x.sized || x.price_cents == null || !info.sizes.length) return `${x.name}: ${priceOf(x)}, ${length(x.duration)}`;
      return `${x.name}: ${info.sizes.map((z) => { const q = quote([x], z); return `${z.name.toLowerCase()} ${money(q.price_cents)} (${length(q.duration)})`; }).join(', ')}`;
    }).join('\n');
  }
  const bookThese = (ids) => (s.mode === 'book' && s.services.length ? null : [{ label: 'Agendar', value: ids.length ? `pick:${ids.join(',')}` : 'book' }]);
  /** Depois de responder uma dúvida no meio do agendamento, volta de onde parou. */
  const resume = (options) => (s.mode && options == null ? ask() : s.mode ? [...(options ?? []), ...ask()] : options ?? menu());

  // ---------- toque em uma opção ----------
  if (value) {
    const [kind, ...rest] = String(value).split(':'), arg = rest.join(':');
    if (kind === 'ask') return done(ask());
    if (kind === 'yes' && s.step === 'confirm') return done(confirm());
    if (kind === 'stop') { reset(); say('Combinado, seu horário continua marcado.'); return done(menu()); }
    if (kind === 'prices') { say(info.services.length ? priceText(info.services) : 'A agenda online está fechada no momento.'); return done(resume(bookThese([]))); }
    if (kind === 'mine') return done(mine());
    if (kind === 'book') { if (s.mode !== 'book') reset('book'); return done(ask()); }
    if (kind === 'move') { const target = s.target; reset('move'); s.target = target; return done(ask()); }
    if (kind === 'pick') { reset('book'); s.services = clean({ services: arg.split(',').map(Number) }, info).services; return done(ask()); }
    if (kind === 'service') { Object.assign(s, { services: [], ready: false, start: '' }); return done(ask()); }
    if (kind === 'svc') {
      s.mode = 'book';
      s.services = clean({ services: [...s.services, Number(arg)] }, info).services;
      return done(ask());
    }
    if (kind === 'size') { s.size = clean({ size: arg }, info).size; s.start = ''; return done(ask()); }
    if (kind === 'slot' && isLocal(arg)) { s.start = arg; return done(ask()); }
    if (kind === 'more') { s.page++; s.wish = {}; s.start = ''; return done(ask()); }
    if (kind === 'time') { Object.assign(s, { start: '', wish: {}, page: 0 }); return done(ask()); }
    if (kind === 'target') { s.target = arg; return done(ask()); }
    if (kind === 'me' && me) { s.name = String(me.name ?? '').slice(0, 80); s.phone = String(me.phone ?? '').replace(/\D/g, '').slice(-11); return done(ask()); }
    if (kind === 'human') { say(human() ? 'Claro! É só tocar no botão abaixo.' : 'Ainda não há um telefone cadastrado aqui.'); return done(resume()); }
  }
  function mine() {
    const list = upcoming();
    if (!list.length) { say(`Não encontrei horário marcado neste aparelho.${human() ? ' Se marcou por outro, a equipe confirma para você.' : ''}`); return resume(); }
    say(list.map((a) => `${a.service}\n${when(a.start)}, ${a.status === 'confirmed' ? 'confirmado' : 'aguardando confirmação'}`).join('\n\n'));
    return [{ label: 'Trocar horário', value: 'move' }, { label: 'Cancelar', value: 'cancel' }];
  }
  if (value === 'cancel') { reset('cancel'); return done(ask()); }

  // ---------- texto livre ----------
  let body = String(text).trim().slice(0, 300), greeted = false;
  while (HELLO.test(body)) { body = body.replace(HELLO, ''); greeted = true; }
  const q = norm(body);
  if (!q) {
    say(`Olá! ${/virtual/i.test(agenda.name) ? 'Este é' : `Sou ${agenda.name},`} o atendimento virtual de ${b.name}. Posso marcar, trocar ou cancelar horários e responder sobre preços e procedimentos. O que você precisa?`);
    return done(s.mode ? ask() : menu());
  }
  const has = (k) => INTENTS[k].test(q);

  if (has('urgent')) {
    human();
    say('Isso precisa de atenção agora. Se há falta de ar, inchaço no rosto, queimadura ou piora rápida, procure um pronto atendimento ou ligue 192 (SAMU). Avise também a equipe.');
    return done([]);
  }
  if (has('human')) { say(human() ? 'Claro! É só tocar no botão abaixo.' : 'Ainda não há um telefone cadastrado aqui, mas posso ajudar com horários e preços.'); return done(resume()); }

  if (s.mode && /^(cancela\w*|deixa( (pra|para) la)?|desist\w*|parar?|nao quero mais|esquece)$/.test(q)) { reset(); say('Tudo bem, parei por aqui. Nada foi alterado.'); return done(menu()); }

  const found = findServices(body, info.services, info.sizes);
  const w = parseWhen(found.rest, today);
  const timed = understood(w);
  // Nome e telefone, quando é isso que falta.
  const question = body.includes('?') || ['cancel', 'move', 'mine', 'price', 'duration', 'hours', 'address', 'list'].some(has);
  if (s.step === 'contact' && !question && (/\d{4}/.test(body) || !(timed || found.services.length))) {
    const phone = /(?:\+?55[\s.-]*)?\(?\b0?(\d{2})\)?[\s.-]*(9?[\s.-]?\d{4})[\s.-]*(\d{4})\b/.exec(body);
    if (phone) s.phone = (phone[1] + phone[2] + phone[3]).replace(/\D/g, '');
    const name = body.replace(phone?.[0] ?? '', ' ').replace(/\b(meu nome [ée]|me chamo|(eu )?sou( [ao])?|(meu |o )?(whats\w*|telefone|celular|n[úu]mero|zap)( [ée])?)(?![\p{L}])/giu, ' ')
      .replace(/[^\p{L}\s'.-]/gu, ' ').replace(/(^|\s)[ée](?=\s|$)/giu, ' ').replace(/\s+/g, ' ').replace(/^[\s.-]+|[\s.-]+$/g, '');
    if (/\p{L}{2}/u.test(name) && name.split(' ').length <= 6) s.name = name.slice(0, 80);
    if (!phone && /\d{5}/.test(body)) say('Esse número parece incompleto. Preciso do DDD e de todos os dígitos.');
    if (phone || s.name) return done(ask());
  }
  if (s.step === 'confirm') {
    if (YES.test(q) && !/\b(outr[oa]|mud\w*|troc\w*|mas)\b/.test(q)) return done(confirm());
    if (NO.test(q) && s.mode === 'cancel') { reset(); say('Combinado, seu horário continua marcado.'); return done(menu()); }
  }

  const learned = findAnswer(body, agenda.faq);
  if (has('cancel')) { reset('cancel'); return done(ask()); }
  if (has('move')) { reset('move'); s.wish = pickWish(w); return done(ask()); }
  if (has('mine')) return done(mine());
  if (learned) { say(learned); return done(resume(s.mode ? null : bookThese(found.services))); }
  if (has('address')) { say(b.address ? `Ficamos em ${b.address}.` : `O endereço ainda não está cadastrado aqui.${human() ? ' A equipe informa para você.' : ''}`); return done(resume()); }
  if (has('health')) {
    human();
    const visit = info.services.find((x) => /avalia/.test(norm(x.name)));
    say(`Isso precisa ser visto por uma pessoa, então não oriento por aqui. Conte esse detalhe à equipe antes de qualquer procedimento.${visit ? ` Um bom começo é ${visit.name}.` : ''}`);
    return done(visit && !s.mode ? [{ label: `Agendar ${visit.name}`, value: `pick:${visit.id}` }] : resume());
  }
  if (has('mirror') && info.mirror) { say('Dá para ver como ficaria em você: mostre um exemplo, envie sua foto e veja o resultado.'); return done([{ label: 'Abrir o espelho', value: 'go:mirror' }, ...(s.mode ? ask() : [])]); }
  const about = found.services.length ? found.services : found.maybe;
  if (has('price') || has('duration')) {
    const list = (about.length ? about : s.services.length ? s.services : info.services.map((x) => x.id)).map((id) => info.services.find((x) => x.id === id));
    if (list.length) { say(priceText(list)); return done(resume(bookThese(about))); }
  }
  if (has('list')) { say(info.services.length ? `Fazemos ${join(info.services.map((x) => x.name))}.` : 'A agenda online está fechada no momento.'); return done(resume(bookThese([]))); }
  if (has('hours') && !found.services.length && !/\b(vagas?|livres?|disponi\w*)\b/.test(q)) { say(hoursText(w)); return done(resume(s.mode ? null : bookThese([]))); }

  // Pedido de agendamento, completo ou em pedaços.
  if (found.services.length || found.maybe.length || timed || found.size || has('book') || (s.mode && NO.test(q))) {
    if (!s.mode) s.mode = 'book';
    if (s.mode === 'book' && found.services.length) {
      const adding = /\b(tambem|mais|junto|e)\b/.test(q) && s.services.length > 0 && !/\b(so|apenas|em vez|na verdade)\b/.test(q);
      s.services = clean({ services: adding ? [...s.services, ...found.services] : found.services }, info).services;
      s.start = '';
    }
    if (found.size) { s.size = found.size; s.start = ''; }
    if (timed) { s.wish = pickWish(w, s.wish); s.start = ''; s.page = 0; } else if (NO.test(q)) { s.start = ''; s.wish = {}; if (s.step === 'when') s.page++; }
    if (s.mode === 'book' && !s.services.length && found.maybe.length) {
      s.step = 'service'; say('Qual destes?');
      return done(found.maybe.map((id) => ({ label: info.services.find((x) => x.id === id).name, value: `svc:${id}` })));
    }
    return done(ask());
  }
  if (/\b(obrigad[oa]|valeu|agradec\w*|tchau|ate mais)\b/.test(q)) { say('Eu que agradeço! Se precisar, é só me chamar.'); return done(s.mode ? ask() : []); }
  if (YES.test(q) && !s.mode) { s.mode = 'book'; return done(ask()); }

  agenda.missed(body);
  say(`Ainda não sei responder isso. Anotei a pergunta para a equipe${human() ? ', e você também pode falar com ela agora' : ''}.`);
  return done(greeted && !s.mode ? menu() : resume());

  /** Junta o pedido novo ao anterior: "sexta" e depois "de tarde" vira sexta à tarde. */
  function pickWish(next, old = {}) {
    const day = next.date || next.weekday !== undefined || next.from;
    const clock = next.time || next.period;
    const out = { ...(day ? {} : { date: old.date, weekday: old.weekday, from: old.from }), ...(clock ? {} : { period: old.period, time: old.time }) };
    for (const k of ['date', 'weekday', 'from', 'period', 'time']) if (next[k] !== undefined) out[k] = next[k];
    return out;
  }
}

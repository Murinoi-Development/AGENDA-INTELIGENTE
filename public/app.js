import { $, $$, html, raw, render, api, store, fmt, toast, busy, maskPhone, whatsapp, siteUrl, inApp, registerWorker, firstName } from './ui.js';
import { parseWhen, understood, matches } from './parse.js';
import { symbol } from './brand.js';
import { syncReminders } from './reminders.js';
import { quote } from './pricing.js';
import { chatView } from './conversa.js';
import { onBack } from './voltar.js';
import { mirrorView, leaveMirror } from './mirror.js';

const root = $('#root');
const S = { info: null, step: 'service', picked: [], size: '', moving: null, days: [], date: null, wish: '', start: null, booking: null };
const PROGRESS = { service: 0.12, when: 0.45, who: 0.75, done: 1, mine: 1, wait: 0.45, mirror: 0.3, chat: 0.3, quote: 0.3 };

const mine = () => store.get('bookings') || [];
/** Busca os horários deste aparelho; `complete` é falso se algum não pôde ser lido. */
async function loadMine() {
  const tokens = mine();
  const results = await Promise.allSettled(tokens.map((t) => api(`/appointments/${t}`)));
  const gone = tokens.filter((_, i) => results[i].reason?.status === 404);
  if (gone.length) store.set('bookings', mine().filter((t) => !gone.includes(t)));
  return { list: results.filter((r) => r.value).map((r) => r.value), complete: !results.some((r) => r.reason && r.reason.status !== 404) };
}
async function refreshReminders(ask) {
  const { list, complete } = await loadMine();
  if (complete) await syncReminders(list, ask);
}
const remember = (token) => store.set('bookings', [...new Set([token, ...mine()])].slice(0, 20));

const chosen = () => S.picked.map((id) => S.info.services.find((s) => s.id === id));
const sized = () => S.info.sizes.length > 0 && chosen().some((s) => s.sized);
const total = () => quote(chosen(), sized() ? S.info.sizes.find((x) => x.name === S.size) : undefined);
const names = () => (S.moving ? S.moving.service : chosen().map((s) => s.name).join(' + '));
const price = (c) => (c == null ? 'valor a combinar' : fmt.money(c));

function shell() {
  const b = S.info.business;
  render(root, html`
    <div class="booking">
      <header class="brand">
        <div id="mark">${raw(symbol(0))}</div>
        <div class="brand-text"><p class="brand-name">${b.name}</p><p class="brand-tag">${b.tagline}</p></div>
        <nav class="brand-links">
          <button class="link" data-go="mine">Meus horários</button>
          ${b.instagram && html`<a class="link" target="_blank" rel="noopener" href="https://instagram.com/${b.instagram}">Instagram</a>`}
          <a class="link quiet" href="${inApp ? './admin.html' : './admin'}">Área da profissional</a>
        </nav>
      </header>
      <main id="view" tabindex="-1"></main>
    </div>`);
}

function go(step, focus = true) {
  if (S.step === 'mirror' && step !== 'mirror') leaveMirror();
  S.step = step;
  $('#mark .symbol').style.setProperty('--grow', PROGRESS[step]);
  VIEWS[step]();
  if (focus) { $('#view').focus({ preventScroll: true }); scrollTo({ top: 0 }); }
}
const back = (to, label) => html`<button class="back" data-go="${to}">← ${label}</button>`;
const groupOf = (t) => (t < '12:00' ? 'Manhã' : t < '18:00' ? 'Tarde' : 'Noite');

const VIEWS = {
  service() {
    render($('#view'), html`
      <h1>Qual cuidado você procura?</h1>
      ${S.look && html`<p class="summary">Agora escolha o serviço para chegar nesse visual.</p>`}
      ${S.info.attendant && html`<form id="talk" class="quick"><label><span class="sr">Escreva o que você precisa</span>
        <input name="text" maxlength="300" autocomplete="off" enterkeyhint="send" placeholder="Escreva: corte na sexta à tarde"></label><button class="primary">Conversar</button></form>`}
      ${S.info.mirror && html`<button class="mirror-card" data-go="mirror"><span class="choice-name">Veja o cabelo dos sonhos em você</span>
        <span>Mostre um exemplo, envie sua foto e veja o resultado.</span></button>`}
      ${[...Map.groupBy ? Map.groupBy(S.info.services, (s) => s.category) : S.info.services.reduce((m, s) => m.set(s.category, [...(m.get(s.category) ?? []), s]), new Map())].map(([category, list]) => html`
        ${category && html`<h2 class="group">${category}</h2>`}<div class="choices">${list.map((s) => html`
        <button class="choice" data-service="${s.id}" aria-pressed="${S.picked.includes(s.id)}">
          <span class="choice-name">${s.name}</span>
          <span class="choice-text">${s.description}</span>
          <span class="choice-meta">${fmt.duration(s.duration)}${s.price_cents != null && ` · ${s.sized ? 'desde ' : ''}${fmt.money(s.price_cents)}`}</span>
        </button>`)}</div>`)}
      ${!S.info.services.length && html`<p class="empty">A agenda online está fechada no momento.</p>`}
      <div id="cart"></div>`);
    cart();
    $('#talk')?.addEventListener('submit', (e) => { e.preventDefault(); S.say = e.target.elements.text.value.trim(); go('chat'); });
  },

  when() {
    render($('#view'), html`
      ${S.moving ? back('done', 'Manter o horário atual') : back('service', names())}
      <h1>${S.moving ? 'Para quando você quer mudar?' : 'Quando fica bom para você?'}</h1>
      <label class="wish"><span class="sr">Descreva quando prefere</span>
        <input id="wish" type="text" autocomplete="off" enterkeyhint="search" placeholder="Escreva do seu jeito: sexta à tarde" value="${S.wish}"></label>
      <div id="slots"></div>`);
    $('#wish').addEventListener('input', (e) => { S.wish = e.target.value; S.date = null; slots(); });
    slots();
  },

  who() {
    const me = store.get('me') || {};
    render($('#view'), html`
      ${back('when', 'Trocar horário')}
      <h1>Falta só o seu contato</h1>
      <p class="summary"><strong>${names()}</strong><br>${fmt.long(S.start)}, às ${fmt.time(S.start)}<br>${fmt.duration(total().duration)} · ${price(S.offer ? S.quote.price_cents : total().price_cents)}</p>
      <form id="who">${contact(me)}
        <label>Quer adiantar algo? <small>opcional</small>
          <textarea name="note" rows="2" maxlength="500" placeholder="Detalhes de saúde podem ficar para a consulta.">${S.look && 'Fiz a simulação no espelho e vou mostrar a foto de exemplo no dia.'}</textarea></label>
        ${consent()}
        <button class="primary">Agendar</button>
      </form>`);
    onSubmit($('#who'), async (d) => {
      try {
        S.booking = await api('/appointments', { method: 'POST', body: { ...d, services: S.picked, size: sized() ? S.size : '', start: S.start, ...(S.offer && { quote: S.offer }) } });
      } catch (e) {
        if (e.status === 409) { await loadDays(); go('when'); }
        throw e;
      }
      store.set('me', { name: d.name, phone: d.phone });
      remember(S.booking.token);
      Object.assign(S, { look: null, picked: [], size: '', offer: null });
      go('done');
      refreshReminders(true);
    });
  },

  done() {
    const a = S.booking, b = S.info.business;
    const active = ['scheduled', 'confirmed'].includes(a.status);
    const title = { scheduled: `Horário reservado, ${firstName(a.name)}`, confirmed: 'Seu horário está confirmado',
      cancelled: 'Horário cancelado', done: 'Atendimento realizado', no_show: 'Atendimento encerrado' }[a.status];
    render($('#view'), html`
      ${back('mine', 'Meus horários')}
      <h1>${title}</h1>
      <p class="summary"><strong>${a.service}</strong><br>${fmt.long(a.start)}, às ${fmt.time(a.start)}${a.price_cents != null && html`<br>${fmt.money(a.price_cents)}`}${b.address && html`<br>${b.address}`}</p>
      ${a.status === 'scheduled' && html`<p>A confirmação será enviada pelo WhatsApp. Este aparelho guarda o agendamento em Meus horários.</p>`}
      <div class="stack">
        ${active && html`<a class="primary" target="_blank" rel="noopener" href="${siteUrl(`/api/appointments/${a.token}/evento.ics`)}">Pôr no meu calendário</a>`}
        ${b.phone && html`<a class="secondary" target="_blank" rel="noopener" href="${whatsapp(b.phone, `Olá! Sobre meu horário de ${a.service} em ${fmt.short(a.start)} às ${fmt.time(a.start)}:`)}">Falar no WhatsApp</a>`}
        ${active && html`<button class="secondary" id="move">Trocar dia ou horário</button><button class="secondary" id="cancel">Cancelar horário</button>`}
        ${!active && html`<button class="primary" data-go="service">Agendar outro horário</button>`}
      </div>`);
    $('#move')?.addEventListener('click', (e) => busy(e.target, async () => { S.moving = a; S.wish = ''; S.date = null; await loadDays(); go('when'); }));
    $('#cancel')?.addEventListener('click', (e) => {
      if (confirm('Cancelar este horário? Ele será liberado para outra pessoa.')) busy(e.target, async () => {
        S.booking = await api(`/appointments/${a.token}/cancel`, { method: 'POST', body: {} });
        go('done');
        refreshReminders();
      });
    });
  },

  quote() {
    const q = S.quote;
    render($('#view'), html`${back('service', 'Procedimentos')}<h1>Seu orçamento, ${firstName(q.name)}</h1>
      <p class="summary"><strong>${q.service}</strong><br>${q.size && html`Cabelo ${q.size.toLowerCase()}<br>`}${fmt.duration(q.duration)} · ${price(q.price_cents)}<br>${q.valid ? `Vale até ${fmt.full(q.valid_until)}` : 'Este orçamento não vale mais'}</p>
      ${q.note && html`<p>${q.note}</p>`}
      <div class="stack">${q.valid && html`<button class="primary" id="use">Escolher o horário</button>`}
        ${S.info.attendant && html`<button class="secondary" data-go="chat">Tirar uma dúvida</button>`}
        ${!q.valid && html`<button class="secondary" data-go="service">Ver procedimentos</button>`}</div>`);
    $('#use')?.addEventListener('click', (e) => busy(e.target, async () => { Object.assign(S, { picked: q.services, size: q.size, moving: null, date: null, offer: q.token }); await loadDays(); go('when'); }));
  },

  chat() {
    const start = S.say; S.say = '';
    chatView($('#view'), { back: back('service', 'Procedimentos'), name: S.info.attendant, ai: S.info.ai, tokens: mine, start,
      onBooked: (token) => { remember(token); refreshReminders(true); },
      onGo: (to, { booked, services, size }) => busy(null, async () => {
        if (to === 'done') { S.booking = await api(`/appointments/${booked}`); go('done'); }
        else if (to === 'mirror') go('mirror');
        else if (to === 'wait') { Object.assign(S, { picked: services, size, moving: null }); await loadDays(); go('wait'); }
      }) });
  },

  mirror() {
    mirrorView($('#view'), { back: back('service', 'Serviços'), onBook: () => { S.look = true; go('service'); } });
  },

  async mine() {
    render($('#view'), html`${back('service', 'Agendar')}<h1>Meus horários</h1><div id="list"><p class="empty">Carregando…</p></div>`);
    const { list, complete } = await loadMine();
    if (S.step !== 'mine') return;
    S.list = list.sort((a, b) => b.start.localeCompare(a.start));
    const label = { scheduled: 'Aguardando confirmação', confirmed: 'Confirmado', cancelled: 'Cancelado', done: 'Realizado', no_show: 'Encerrado' };
    render($('#list'), S.list.length ? html`<div class="choices">${S.list.map((a) => html`
      <button class="choice" data-booking="${a.token}"><span class="choice-name">${a.service}</span>
        <span class="choice-text">${fmt.long(a.start)}, às ${fmt.time(a.start)}</span>
        <span class="choice-meta">${label[a.status]}</span></button>`)}</div>`
      : html`<p class="empty">${complete ? 'Os horários marcados neste aparelho aparecem aqui.' : 'Não foi possível carregar. Verifique a internet.'}</p>`);
  },

  wait() {
    render($('#view'), html`
      ${back('when', 'Ver horários')}
      <h1>Avise quando abrir uma vaga</h1>
      <p>Se surgir um horário que combine com você, entramos em contato.</p>
      <form id="waitform">
        <label>Quando seria ideal? <input name="preference" maxlength="120" value="${S.wish}" placeholder="Quinta de manhã"></label>
        ${contact(store.get('me') || {})}${consent()}
        <button class="primary">Entrar na lista de espera</button>
      </form>`);
    onSubmit($('#waitform'), async (d) => {
      await api('/waitlist', { method: 'POST', body: { ...d, service_id: S.picked[0] } });
      toast('Pronto! Você está na lista de espera.');
      go('service');
    });
  },
};

/** Barra com o total, que aparece quando há algo escolhido. */
function cart() {
  document.querySelectorAll('[data-service]').forEach((b) => b.setAttribute('aria-pressed', S.picked.includes(+b.dataset.service)));
  const q = total(), n = S.picked.length;
  render($('#cart'), n > 0 && html`${sized() && html`<fieldset class="lengths"><legend>Qual o comprimento do seu cabelo?</legend><div class="chips">${S.info.sizes.map((x) => html`
      <label class="chip"><input type="radio" name="size" value="${x.name}" ${x.name === S.size && 'checked'}><span>${x.name}</span></label>`)}</div></fieldset>`}
    <div class="bar"><p role="status"><b>${n === 1 ? '1 procedimento' : `${n} procedimentos`}</b><span>${sized() && !S.size ? 'Escolha o comprimento' : `${fmt.duration(q.duration)} · ${price(q.price_cents)}`}</span></p>
      <button class="primary" data-next ${sized() && !S.size && 'disabled'}>Ver horários</button></div>`);
  document.querySelectorAll('[name=size]').forEach((r) => { r.onchange = () => { S.size = r.value; S.offer = null; cart(); $('[name=size]:checked').focus(); }; });
}

const contact = (me) => html`
  <label>Seu nome <input name="name" required maxlength="80" autocomplete="name" value="${me.name}"></label>
  <label>WhatsApp com DDD <input name="phone" required type="tel" inputmode="tel" autocomplete="tel-national" placeholder="(00) 00000-0000" value="${me.phone}"></label>`;
const consent = () => html`<label class="check"><input type="checkbox" name="consent" required>
  <span>Autorizo o uso destes dados para o agendamento e o contato sobre meu atendimento.</span></label>`;
function onSubmit(form, fn) {
  maskPhone(form.elements.phone);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    d.consent = form.elements.consent.checked;
    busy($('button.primary', form), () => fn(d));
  });
}

function slots() {
  const wish = parseWhen(S.wish, S.info.today);
  const filtering = understood(wish);
  const days = S.days.map((d) => ({ date: d.date, slots: d.slots.filter((s) => !filtering || matches(wish, `${d.date}T${s.time}`)) }));
  const open = days.filter((d) => d.slots.length);
  if (!open.some((d) => d.date === S.date)) S.date = open[0]?.date ?? null;
  const hint = S.wish.trim() && !filtering
    ? html`<p class="hint">Tente um dia ou período, como “terça de manhã” ou “dia 15”.</p>` : '';
  const waitButton = !S.moving && html`<button class="link" data-go="wait">Nenhum serve? Entrar na lista de espera</button>`;
  if (!open.length) {
    render($('#slots'), html`${hint}<p class="empty">Não há horário livre ${filtering ? 'para esse pedido' : 'nos próximos dias'}.</p>${waitButton}`);
    return;
  }
  const picks = open.map((d) => ({ date: d.date, best: d.slots.filter((s) => s.best) })).filter((d) => d.best.length).slice(0, 3)
    .map((d, i) => `${d.date}T${d.best.at(i % 2 ? -1 : 0).time}`); // alterna começo e fim do dia
  const day = open.find((d) => d.date === S.date);
  const groups = Object.groupBy ? Object.groupBy(day.slots, (s) => groupOf(s.time))
    : day.slots.reduce((g, s) => ((g[groupOf(s.time)] ??= []).push(s), g), {});
  const strip = $('.days')?.scrollLeft ?? 0;
  render($('#slots'), html`${hint}
    ${picks.length > 0 && html`<section class="picks"><h2>Sugestões da agenda</h2><div>${picks.map((p) => html`
      <button data-start="${p}"><b>${fmt.time(p)}</b><span>${fmt.weekday(p)}, ${fmt.short(p)}</span></button>`)}</div></section>`}
    <div class="days" role="group" aria-label="Dias com horário livre">${open.map((d) => html`
      <button data-date="${d.date}" aria-pressed="${d.date === S.date}"><span>${fmt.weekday(d.date)}</span><b>${fmt.day(d.date)}</b><span>${fmt.month(d.date)}</span></button>`)}</div>
    ${Object.entries(groups).map(([g, list]) => html`<section class="period"><h2>${g}</h2><div class="times">${list.map((s) => html`
      <button data-start="${`${day.date}T${s.time}`}">${s.time}</button>`)}</div></section>`)}
    ${waitButton}`);
  $('.days').scrollLeft = strip;
}
async function moveTo(start) {
  if (!confirm(`Mudar para ${fmt.long(start)}, às ${fmt.time(start)}?`)) return;
  try { S.booking = await api(`/appointments/${S.moving.token}/move`, { method: 'POST', body: { start } }); } catch (e) {
    if (e.status === 409) { await loadDays(); slots(); }
    throw e;
  }
  S.moving = null;
  go('done'); toast('Horário alterado.');
  refreshReminders();
}
async function loadDays() {
  const q = S.moving ? `booking=${S.moving.token}` : new URLSearchParams({ services: S.picked.join(','), size: sized() ? S.size : '' });
  S.days = (await api(`/availability?${q}&days=${Math.min(60, S.info.horizonDays + 1)}`)).days;
}

root.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.go) go(b.dataset.go);
  else if (b.dataset.service) {
    const id = +b.dataset.service;
    S.offer = null; // mudou a escolha: vale o preço da tabela
    S.picked = S.picked.includes(id) ? S.picked.filter((x) => x !== id) : [...S.picked, id].slice(0, 8);
    cart();
  } else if (b.dataset.next !== undefined) busy(b, async () => { S.moving = null; S.date = null; await loadDays(); go('when'); });
  else if (b.dataset.date) { S.date = b.dataset.date; slots(); $(`[data-date="${S.date}"]`)?.focus({ preventScroll: true }); }
  else if (b.dataset.start && S.moving) busy(b, () => moveTo(b.dataset.start));
  else if (b.dataset.start) { S.start = b.dataset.start; go('who'); }
  else if (b.dataset.booking) { S.booking = S.list.find((a) => a.token === b.dataset.booking); go('done'); }
});

async function init() {
  // No app, quem já entrou como profissional abre direto no painel. "Ver como cliente" vem com ?site.
  const query = new URLSearchParams(location.search);
  if (inApp && store.get('session') && !query.has('site') && !query.has('a')) { location.replace('./admin.html'); return; }
  try {
    S.info = await api('/info');
  } catch (e) {
    render(root, html`<div class="offline"><p>${e.message}</p><button class="primary">Tentar de novo</button></div>`);
    $('button', root).onclick = init;
    return;
  }
  shell();
  refreshReminders();
  const offer = query.get('o');
  if (offer) {
    history.replaceState(null, '', location.pathname);
    try { S.quote = { ...await api(`/quotes/${encodeURIComponent(offer)}`), token: offer }; go('quote', false); return; } catch (e) { toast(e.message, true); }
  }
  const token = query.get('a');
  if (token) {
    history.replaceState(null, '', location.pathname);
    try { S.booking = await api(`/appointments/${encodeURIComponent(token)}`); remember(token); go('done', false); return; }
    catch (e) { toast(e.message, true); }
  }
  requestAnimationFrame(() => go('service', false));
}
registerWorker();
onBack(() => { const b = $('.back'); b?.click(); return !!b; });
init();

import { $, $$, html, raw, render, api, store, fmt, toast, busy, maskPhone, whatsapp, siteUrl, inApp, registerWorker, firstName } from './ui.js';
import { parseWhen, understood, matches } from './parse.js';
import { symbol } from './brand.js';
import { syncReminders } from './reminders.js';
import { mirrorView, leaveMirror } from './mirror.js';

const root = $('#root');
const S = { info: null, step: 'service', service: null, days: [], date: null, wish: '', start: null, booking: null };
const PROGRESS = { service: 0.12, when: 0.45, who: 0.75, done: 1, mine: 1, wait: 0.45, mirror: 0.3 };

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
          <a class="link quiet" href="${inApp ? './admin.html' : '/admin'}">Área da profissional</a>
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
      ${S.info.mirror && html`<button class="mirror-card" data-go="mirror"><span class="choice-name">Veja o cabelo dos sonhos em você</span>
        <span>Mostre um exemplo, envie sua foto e veja o resultado.</span></button>`}
      <div class="choices">${S.info.services.map((s) => html`
        <button class="choice" data-service="${s.id}">
          <span class="choice-name">${s.name}</span>
          <span class="choice-text">${s.description}</span>
          <span class="choice-meta">${fmt.duration(s.duration)}${s.price_cents != null && ` · ${fmt.money(s.price_cents)}`}</span>
        </button>`)}
        ${!S.info.services.length && html`<p class="empty">A agenda online está fechada no momento.</p>`}
      </div>`);
  },

  when() {
    render($('#view'), html`
      ${back('service', S.service.name)}
      <h1>Quando fica bom para você?</h1>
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
      <p class="summary"><strong>${S.service.name}</strong><br>${fmt.long(S.start)}, às ${fmt.time(S.start)}</p>
      <form id="who">${contact(me)}
        <label>Quer adiantar algo? <small>opcional</small>
          <textarea name="note" rows="2" maxlength="500" placeholder="Detalhes de saúde podem ficar para a consulta.">${S.look && 'Fiz a simulação no espelho e vou mostrar a foto de exemplo no dia.'}</textarea></label>
        ${consent()}
        <button class="primary">Agendar</button>
      </form>`);
    onSubmit($('#who'), async (d) => {
      try {
        S.booking = await api('/appointments', { method: 'POST', body: { ...d, service_id: S.service.id, start: S.start } });
      } catch (e) {
        if (e.status === 409) { await loadDays(); go('when'); }
        throw e;
      }
      store.set('me', { name: d.name, phone: d.phone });
      remember(S.booking.token);
      S.look = null;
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
      <p class="summary"><strong>${a.service}</strong><br>${fmt.long(a.start)}, às ${fmt.time(a.start)}${b.address && html`<br>${b.address}`}</p>
      ${a.status === 'scheduled' && html`<p>A confirmação será enviada pelo WhatsApp. Este aparelho guarda o agendamento em Meus horários.</p>`}
      <div class="stack">
        ${active && html`<a class="primary" target="_blank" rel="noopener" href="${siteUrl(`/api/appointments/${a.token}/evento.ics`)}">Pôr no meu calendário</a>`}
        ${b.phone && html`<a class="secondary" target="_blank" rel="noopener" href="${whatsapp(b.phone, `Olá! Sobre meu horário de ${a.service} em ${fmt.short(a.start)} às ${fmt.time(a.start)}:`)}">Falar no WhatsApp</a>`}
        ${active && html`<button class="secondary" id="cancel">Cancelar horário</button>`}
        ${!active && html`<button class="primary" data-go="service">Agendar outro horário</button>`}
      </div>`);
    $('#cancel')?.addEventListener('click', (e) => {
      if (confirm('Cancelar este horário? Ele será liberado para outra pessoa.')) busy(e.target, async () => {
        S.booking = await api(`/appointments/${a.token}/cancel`, { method: 'POST', body: {} });
        go('done');
        refreshReminders();
      });
    });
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
      await api('/waitlist', { method: 'POST', body: { ...d, service_id: S.service.id } });
      toast('Pronto! Você está na lista de espera.');
      go('service');
    });
  },
};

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
  const waitButton = html`<button class="link" data-go="wait">Nenhum serve? Entrar na lista de espera</button>`;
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
async function loadDays() {
  S.days = (await api(`/availability?service=${S.service.id}&days=${Math.min(60, S.info.horizonDays + 1)}`)).days;
}

root.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.go) go(b.dataset.go);
  else if (b.dataset.service) busy(b, async () => {
    S.service = S.info.services.find((s) => s.id === +b.dataset.service);
    await loadDays(); go('when');
  });
  else if (b.dataset.date) { S.date = b.dataset.date; slots(); $(`[data-date="${S.date}"]`)?.focus({ preventScroll: true }); }
  else if (b.dataset.start) { S.start = b.dataset.start; go('who'); }
  else if (b.dataset.booking) { S.booking = S.list.find((a) => a.token === b.dataset.booking); go('done'); }
});

async function init() {
  try {
    S.info = await api('/info');
  } catch (e) {
    render(root, html`<div class="offline"><p>${e.message}</p><button class="primary">Tentar de novo</button></div>`);
    $('button', root).onclick = init;
    return;
  }
  shell();
  refreshReminders();
  const token = new URLSearchParams(location.search).get('a');
  if (token) {
    history.replaceState(null, '', location.pathname);
    try { S.booking = await api(`/appointments/${encodeURIComponent(token)}`); remember(token); go('done', false); return; }
    catch (e) { toast(e.message, true); }
  }
  requestAnimationFrame(() => go('service', false));
}
registerWorker();
init();

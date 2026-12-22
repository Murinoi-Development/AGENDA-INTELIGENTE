import { $, $$, html, raw, render, api, store, fmt, toast, busy, maskPhone, whatsapp, siteUrl, inApp, registerWorker, firstName, same } from './ui.js';
import { parseWhen, matches, understood, resolveDate, plusDays, dow, norm } from './parse.js';
import { symbol } from './brand.js';

const root = $('#root');
const S = { tab: 'agenda', date: null, today: null, info: null, services: [], agenda: null, lastId: null, search: '' };
const PX = 1.15; // pixels por minuto
const STATUS = { scheduled: 'A confirmar', confirmed: 'Confirmado', done: 'Realizado', no_show: 'Faltou', cancelled: 'Cancelado' };
const wide = matchMedia('(min-width: 860px)');
const min = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

async function admin(path, method, body) {
  try { return await api(`/admin${path}`, { method, body }); } catch (e) {
    if (e.status === 401) { store.del('session'); $('dialog')?.remove(); login(); }
    throw e;
  }
}

// ---------- entrada ----------
function login() {
  S.agenda = null;
  render(root, html`<main class="login">
    ${raw(symbol(1))}<h1>Painel da agenda</h1>
    <form><label>E-mail <input name="email" type="email" required autocomplete="username"></label>
      <label>Senha <input name="password" type="password" required autocomplete="current-password"></label>
      <button class="primary">Entrar</button></form>
    <a class="link" href="${inApp ? './index.html' : '/'}">Ir para o agendamento</a></main>`);
  $('form').addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button', e.target), async () => {
      const r = await api('/login', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      if (r.token) store.set('session', r.token);
      await boot();
    });
  });
}

const TABS = [['agenda', 'Agenda'], ['radar', 'Radar'], ['clientes', 'Clientes'], ['ajustes', 'Ajustes']];
function shell() {
  render(root, html`<div class="panel">
    <nav class="tabs">${raw(symbol(1))}${TABS.map(([id, label]) => html`<button data-tab="${id}">${label}<i id="n-${id}"></i></button>`)}</nav>
    <main id="view"></main></div>`);
}
async function boot() {
  const [info, services] = await Promise.all([api('/info'), admin('/services')]);
  Object.assign(S, { info, services, today: info.today, date: S.date || info.today });
  shell();
  await tab('agenda');
}
async function tab(id) {
  S.tab = id;
  $$('[data-tab]').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === id ? 'page' : 'false'));
  try { await VIEWS[id](); } catch (e) { toast(e.message, true); }
}

// ---------- agenda ----------
const range = () => {
  if (!wide.matches) return [S.date, S.date];
  const monday = plusDays(S.date, -((dow(S.date) + 6) % 7));
  return [monday, plusDays(monday, 6)];
};
async function loadAgenda() {
  const [from, to] = range();
  const a = await admin(`/agenda?from=${from}&to=${to}`);
  if (S.lastId !== null && a.lastId > S.lastId) toast('Chegou um novo agendamento.');
  S.lastId = a.lastId;
  S.today = a.now.slice(0, 10);
  return { ...a, from, to };
}
const VIEWS = {
  async agenda() {
    render($('#view'), html`
      <form class="quick"><label><span class="sr">Agendamento rápido</span>
        <input name="q" autocomplete="off" placeholder="Agende escrevendo: Ana sexta 14h retorno"></label><button class="primary">Agendar</button></form>
      <div class="agenda-head"><h1 id="when"></h1>
        <div><button class="secondary" data-move="-1" aria-label="Anterior">←</button><button class="secondary" data-move="0">Hoje</button>
        <button class="secondary" data-move="1" aria-label="Próximo">→</button><button class="secondary" id="block">Bloquear</button></div></div>
      <div id="grid"><p class="empty">Carregando…</p></div>`);
    $('.quick').addEventListener('submit', (e) => { e.preventDefault(); quickAdd(e.target.elements.q); });
    $('#block').onclick = blockDialog;
    S.agenda = await loadAgenda();
    grid(true);
  },

  async radar() {
    render($('#view'), html`<h1>Radar</h1><p class="empty">Carregando…</p>`);
    const r = await admin('/radar');
    if (S.tab !== 'radar') return;
    const row = (x, detail, action) => html`<li><div><b>${x.name}</b><span>${detail}</span></div><div class="row-actions">${action}</div></li>`;
    const wa = (x, msg, label) => html`<a class="secondary" target="_blank" rel="noopener" href="${whatsapp(x.phone, msg)}">${label}</a>`;
    render($('#view'), html`<h1>Radar</h1>
      <section><h2>A confirmar</h2>${r.pending.length ? html`<ul class="rows">${r.pending.map((a) =>
        row(a, `${a.service}, ${fmt.weekday(a.start)} ${fmt.short(a.start)} às ${fmt.time(a.start)}`, html`<button class="secondary" data-open="${a.id}">Abrir</button>`))}</ul>`
        : html`<p class="empty">Tudo confirmado.</p>`}</section>
      <section><h2>Hora de voltar</h2>${r.returns.length ? html`<ul class="rows">${r.returns.map((c) =>
        row(c, `${c.service} em ${fmt.short(c.last_visit)}, retorno ideal ${fmt.short(c.due)}`,
          wa(c, `Olá, ${firstName(c.name)}! Aqui é da ${S.info.business.name}. Já está na época do seu retorno de ${c.service}. Quer escolher um horário? ${siteUrl('/')}`, 'Convidar')))}</ul>`
        : html`<p class="empty">Quem passar do prazo de retorno sem horário marcado aparece aqui.</p>`}</section>
      <section><h2>Lista de espera</h2>${r.waitlist.length ? html`<ul class="rows">${r.waitlist.map((w) =>
        row(w, `${w.service}${w.preference ? `, prefere ${w.preference}` : ''}`,
          html`${wa(w, `Olá, ${firstName(w.name)}! Aqui é da ${S.info.business.name}. Abriu uma vaga para ${w.service}. Ainda tem interesse?`, 'Chamar')}
          <button class="secondary" data-unwait="${w.id}">Remover</button>`))}</ul>`
        : html`<p class="empty">Ninguém esperando vaga.</p>`}</section>`);
    S.pending = r.pending;
  },

  async clientes() {
    render($('#view'), html`<h1>Clientes</h1><input id="search" type="search" placeholder="Buscar por nome ou telefone" aria-label="Buscar cliente" value="${S.search}"><div id="clients"><p class="empty">Carregando…</p></div>`);
    S.clients = await admin('/clients');
    if (S.tab !== 'clientes') return;
    const list = () => {
      const digits = S.search.replace(/\D/g, '');
      const found = S.clients.filter((c) => !S.search.trim() || same(c.name, S.search.trim()) || (digits && c.phone.includes(digits)));
      render($('#clients'), found.length ? html`<ul class="rows">${found.map((c) => html`<li><button class="row-main" data-client="${c.id}"><b>${c.name}</b>
        <span>${c.next_visit ? `Próximo: ${fmt.short(c.next_visit)} às ${fmt.time(c.next_visit)}` : c.last_visit ? `Última visita: ${fmt.full(c.last_visit)}` : fmt.phone(c.phone)}</span></button></li>`)}</ul>`
        : html`<p class="empty">${S.clients.length ? 'Ninguém encontrado.' : 'As clientes entram aqui no primeiro agendamento.'}</p>`);
    };
    $('#search').addEventListener('input', (e) => { S.search = e.target.value; list(); });
    list();
  },

  async ajustes() {
    render($('#view'), html`<h1>Ajustes</h1><p class="empty">Carregando…</p>`);
    const [cfg, services, mirror] = await Promise.all([admin('/settings'), admin('/services'), admin('/mirror')]);
    if (S.tab !== 'ajustes') return;
    S.services = services;
    const names = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
    const num = (name, label, v, lo, hi) => html`<label>${label} <input type="number" required name="${name}" value="${v}" min="${lo}" max="${hi}"></label>`;
    render($('#view'), html`<h1>Ajustes</h1>
      <section><h2>Serviços</h2><ul class="rows">${services.map((s) => html`<li><button class="row-main" data-svc="${s.id}"><b>${s.name}</b>
        <span>${fmt.duration(s.duration)}${s.price_cents != null && ` · ${fmt.money(s.price_cents)}`}${s.return_days > 0 && ` · retorno em ${s.return_days} dias`}${!s.active && ' · oculto'}</span></button></li>`)}</ul>
        <button class="secondary" data-svc="0">Novo serviço</button></section>
      <form id="cfg"><section><h2>Horário de atendimento</h2>
        <p class="hint">Separe turnos com vírgula, como 09:00-12:00, 13:00-18:00. Deixe vazio para fechar o dia.</p>
        ${[1, 2, 3, 4, 5, 6, 0].map((d) => html`<label class="inline">${names[d]} <input name="h${d}" placeholder="Fechado" value="${cfg.hours[d].map((w) => w.join('-')).join(', ')}"></label>`)}</section>
        <section><h2>Regras da agenda online</h2><div class="pair">
          ${num('step', 'Horários a cada (min)', cfg.rules.step, 5, 120)}${num('buffer', 'Pausa entre atendimentos (min)', cfg.rules.buffer, 0, 120)}
          ${num('leadHours', 'Antecedência mínima (horas)', cfg.rules.leadHours, 0, 168)}${num('horizonDays', 'Agenda aberta por (dias)', cfg.rules.horizonDays, 1, 365)}</div></section>
        <section><h2>Seu negócio</h2><div class="pair">
          <label>Nome <input name="name" required maxlength="80" value="${cfg.business.name}"></label>
          <label>Especialidade <input name="tagline" maxlength="120" value="${cfg.business.tagline}"></label>
          <label>WhatsApp <input name="phone" type="tel" value="${cfg.business.phone && fmt.phone(cfg.business.phone)}"></label>
          <label>Instagram <input name="instagram" value="${cfg.business.instagram}"></label></div>
          <label>Endereço <input name="address" maxlength="200" value="${cfg.business.address}"></label></section>
        <button class="primary">Salvar ajustes</button></form>
      <section><h2>Espelho de IA</h2>
        <p>A cliente mostra um exemplo, envia a foto de hoje e vê o cabelo do exemplo nela. ${mirror.online || mirror.onDemand ? `${mirror.online ? 'GPU ligada.' : 'A GPU liga sozinha quando alguém pedir.'} ${mirror.used} de ${mirror.daily} simulações usadas hoje.` : 'GPU desconectada: o espelho não aparece para as clientes.'}</p>
        <form id="mirror"><label class="check"><input type="checkbox" name="enabled" ${mirror.enabled && 'checked'}><span>Mostrar o espelho no agendamento</span></label>
          ${num('daily', 'Limite de simulações por dia', mirror.daily, 1, 5000)}<button class="secondary">Salvar espelho</button></form>
        <button class="link" id="mirror-key">${mirror.hasKey ? 'Trocar a chave da GPU' : 'Criar chave da GPU'}</button></section>
      <section><h2>Agenda no calendário do celular</h2>
        <p>Assine este endereço no Google Agenda ou no Calendário do iPhone para ver os atendimentos junto com seus compromissos. Quem tiver o link vê os nomes, então não compartilhe.</p>
        <div class="copy"><input readonly id="feed" aria-label="Endereço do calendário" value="${siteUrl(cfg.feed)}"><button class="secondary" id="copy">Copiar</button></div>
        <button class="link" id="rotate">Gerar outro link e desativar este</button></section>
      ${!inApp && html`<section><h2>Avisos neste aparelho</h2>
        <p>Receba um aviso quando alguém agendar, cancelar ou entrar na lista de espera. No iPhone, primeiro adicione o painel à Tela de Início.</p>
        <button class="secondary" id="push">Ativar avisos</button></section>
      <section><h2>Cópia de segurança</h2>
        <p>O servidor guarda uma cópia por dia, por 14 dias. Baixe uma de vez em quando para ter os dados fora dele. O arquivo contém dados das clientes, então guarde em local seguro.</p>
        <a class="secondary" href="/api/admin/backup" download>Baixar cópia agora</a></section>`}
      <section><h2>Senha</h2><form id="pass"><div class="pair"><label>Senha atual <input type="password" name="current" required autocomplete="current-password"></label>
        <label>Nova senha <input type="password" name="next" required minlength="10" autocomplete="new-password"></label></div><button class="secondary">Trocar senha</button></form></section>
      <button class="secondary" id="logout">Sair do painel</button>`);
    if (!inApp) setupPush($('#push'));
    maskPhone($('#cfg').elements.phone);
    $('#cfg').addEventListener('submit', (e) => {
      e.preventDefault();
      busy($('button.primary', e.target), async () => {
        const d = Object.fromEntries(new FormData(e.target));
        const hours = {};
        for (let i = 0; i < 7; i++) hours[i] = d[`h${i}`].split(',').map((w) => w.trim()).filter(Boolean)
          .map((w) => w.split(/\s*[-–]\s*/).map((t) => t.trim().padStart(5, '0')));
        await admin('/settings', 'PUT', { hours, business: d, rules: Object.fromEntries(['step', 'buffer', 'leadHours', 'horizonDays'].map((k) => [k, +d[k]])) });
        S.info = await api('/info');
        toast('Ajustes salvos.');
      });
    });
    $('#copy').onclick = async () => {
      try { await navigator.clipboard.writeText($('#feed').value); toast('Link copiado.'); } catch { $('#feed').select(); toast('Link selecionado. Copie manualmente.'); }
    };
    $('#rotate').onclick = (e) => { if (confirm('O link atual vai parar de funcionar. Continuar?')) busy(e.target, async () => { $('#feed').value = siteUrl((await admin('/feed/rotate', 'POST', {})).feed); toast('Novo link criado.'); }); };
    $('#mirror').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target.elements;
      busy($('button', e.target), async () => { await admin('/mirror', 'PUT', { enabled: f.enabled.checked, daily: +f.daily.value }); toast('Espelho salvo.'); });
    });
    $('#mirror-key').onclick = (e) => {
      if (mirror.hasKey && !confirm('A GPU atual vai desconectar até receber a nova chave. Continuar?')) return;
      busy(e.target, async () => {
        const { key } = await admin('/mirror/key', 'POST', {});
        mirror.hasKey = true;
        dialog(html`<h2>Chave da GPU</h2><p>Copie agora; ela não aparece de novo. Use em CHAVE_GPU na máquina com a placa.</p><input readonly aria-label="Chave da GPU" value="${key}">`);
      });
    };
    $('#pass').addEventListener('submit', (e) => {
      e.preventDefault();
      busy($('button', e.target), async () => { await admin('/password', 'POST', Object.fromEntries(new FormData(e.target))); e.target.reset(); toast('Senha trocada.'); });
    });
    $('#logout').onclick = (e) => busy(e.target, async () => { await pushOff().catch(() => {}); await admin('/logout', 'POST', {}); store.del('session'); login(); });
  },
};

// ---------- avisos ----------
const subscription = async () => (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription();
async function pushOff() {
  const sub = await subscription();
  if (!sub) return;
  await admin('/push', 'POST', { endpoint: sub.endpoint, remove: true });
  await sub.unsubscribe();
}
async function setupPush(button) {
  if (!('PushManager' in window) || !('Notification' in window)) {
    button.disabled = true; button.textContent = 'Este navegador não recebe avisos'; return;
  }
  const label = async () => { button.textContent = (await subscription()) ? 'Desativar avisos' : 'Ativar avisos'; };
  button.onclick = () => busy(button, async () => {
    if (await subscription()) { await pushOff(); toast('Avisos desativados.'); } else {
      if (await Notification.requestPermission() !== 'granted') throw new Error('Permita as notificações nas configurações do navegador.');
      const { key } = await admin('/push');
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      try { await admin('/push', 'POST', { endpoint: sub.endpoint }); } catch (e) { await sub.unsubscribe(); throw e; }
      toast('Avisos ativados neste aparelho.');
    }
    await label();
  });
  await label();
}

function grid(first) {
  const a = S.agenda;
  if (!a || !$('#grid')) return;
  const days = []; for (let d = a.from; d <= a.to; d = plusDays(d, 1)) days.push(d);
  const times = [...Object.values(a.hours).flat(2).map(min), ...a.appointments.flatMap((x) => [min(fmt.time(x.start)), min(fmt.time(x.end)) || 1440])];
  const lo = Math.floor(Math.min(...times, 540) / 60) * 60, hi = Math.ceil(Math.max(...times, 1080) / 60) * 60;
  const nowMin = min(fmt.time(a.now));
  $('#when').textContent = days.length > 1 ? `${fmt.day(a.from)} ${fmt.month(a.from)} a ${fmt.day(a.to)} ${fmt.month(a.to)}` : a.from === S.today ? `Hoje, ${fmt.day(a.from)} de ${fmt.month(a.from)}` : fmt.long(a.from);
  const box = (d, x) => {
    const s = x.start < d ? lo : Math.max(lo, min(fmt.time(x.start)));
    const e = x.end.slice(0, 10) > d ? hi : Math.min(hi, min(fmt.time(x.end)));
    return e > s && `top:${(s - lo) * PX}px;height:${(e - s) * PX - 2}px`;
  };
  const strip = !wide.matches && html`<div class="days">${Array.from({ length: 14 }, (_, i) => plusDays(S.date, i - 3)).map((d) => html`
    <button data-day="${d}" aria-pressed="${d === S.date}"><span>${fmt.weekday(d)}</span><b>${fmt.day(d)}</b></button>`)}</div>`;
  render($('#grid'), html`${strip}<div class="grid" style="--h:${(hi - lo) * PX}px;--hour:${60 * PX}px;--n:${days.length}">
    <div class="hours">${Array.from({ length: (hi - lo) / 60 }, (_, i) => html`<span style="top:${i * 60 * PX}px">${hhmm(lo + i * 60)}</span>`)}</div>
    ${days.map((d) => html`<div class="col">${days.length > 1 && html`<div class="col-head${d === S.today && ' is-today'}">${fmt.weekday(d)} <b>${fmt.day(d)}</b></div>`}
      <div class="lane" data-lane="${d}" data-lo="${lo}">
        ${(a.hours[dow(d)] || []).map((w) => html`<div class="open" style="top:${(min(w[0]) - lo) * PX}px;height:${(min(w[1]) - min(w[0])) * PX}px"></div>`)}
        ${a.blocks.filter((b) => b.start.slice(0, 10) <= d && b.end > d && box(d, b)).map((b) => html`<button class="blocked" data-blockid="${b.id}" style="${box(d, b)}">${b.reason || 'Bloqueado'}</button>`)}
        ${a.appointments.filter((x) => x.start.slice(0, 10) === d).map((x) => html`<button class="appt ${x.status}" data-open="${x.id}" style="${box(d, x)}">
          <b>${x.name}</b><span>${fmt.time(x.start)} ${x.service}</span></button>`)}
        ${d === S.today && nowMin >= lo && nowMin <= hi && html`<div class="now" style="top:${(nowMin - lo) * PX}px"></div>`}
      </div></div>`)}</div>`);
  const badge = $('#n-radar'); if (badge) badge.className = a.waiting || a.appointments.some((x) => x.status === 'scheduled') ? 'on' : '';
  if (first && !wide.matches) { const el = $('.days [aria-pressed=true]'); el.parentElement.scrollLeft = el.offsetLeft - el.parentElement.offsetLeft - 16; }
}
async function refresh() {
  if (S.tab === 'agenda' && $('#grid')) { S.agenda = await loadAgenda(); grid(true); } else await tab(S.tab);
}
// Site e apps leem a mesma agenda; esta checagem leve mantém tudo em dia.
setInterval(async () => {
  if (document.hidden || S.tab !== 'agenda' || !S.agenda) return;
  try { const next = await loadAgenda(); if (S.agenda && next.from === range()[0]) { S.agenda = next; const x = $('.days')?.scrollLeft; grid(); if (x != null) $('.days').scrollLeft = x; } } catch { /* tenta de novo no próximo ciclo */ }
}, 20000);
wide.addEventListener('change', () => { if (S.agenda && S.tab === 'agenda') refresh().catch(() => {}); });

// ---------- diálogos ----------
function dialog(content) {
  $('dialog')?.remove();
  const d = document.createElement('dialog');
  render(d, html`<button class="close" aria-label="Fechar">×</button>${content}`);
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  $('.close', d).onclick = () => d.close();
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  d.showModal();
  return d;
}

function quickAdd(input) {
  const w = parseWhen(input.value, S.today);
  let rest = w.rest;
  const active = S.services.filter((s) => s.active);
  // Reconhece o serviço pela palavra mais marcante do nome.
  const words = norm(rest).split(' ');
  let svc, hit = '';
  for (const s of active) for (const word of norm(s.name).split(/\W+/)) {
    const unique = active.filter((o) => norm(o.name).split(/\W+/).includes(word)).length === 1;
    if (word.length > 3 && unique && words.includes(word)) { svc ??= s; hit += ` ${word}`; }
  }
  const drop = new Set([...hit.split(' '), 'para', 'pra', 'com', 'de', 'as', 'no', 'na', 'marcar', 'agendar']);
  rest = rest.split(' ').filter((x) => !drop.has(norm(x))).join(' ');
  apptDialog({ name: rest, date: resolveDate(w, S.today) || S.date, time: w.time || '', service_id: svc?.id }, () => { input.value = ''; });
}

async function apptDialog(pre, onDone) {
  const clients = await admin('/clients').catch((e) => { toast(e.message, true); return null; });
  if (!clients) return;
  const known = pre.name && clients.filter((c) => same(c.name, pre.name));
  const one = known?.length === 1 ? known[0] : null;
  const d = dialog(html`<h2>Novo atendimento</h2><form>
    <label>Cliente <input name="name" required maxlength="80" list="known" autocomplete="off" value="${one?.name ?? pre.name}"></label>
    <datalist id="known">${clients.map((c) => html`<option value="${c.name}">${fmt.phone(c.phone)}</option>`)}</datalist>
    <label>WhatsApp com DDD <input name="phone" type="tel" required value="${one && fmt.phone(one.phone)}"></label>
    <label>Serviço <select name="service_id">${S.services.filter((s) => s.active).map((s) => html`<option value="${s.id}" ${s.id === pre.service_id && 'selected'}>${s.name} (${fmt.duration(s.duration)})</option>`)}</select></label>
    <div class="pair"><label>Dia <input type="date" name="date" required value="${pre.date}"></label><label>Hora <input type="time" name="time" required value="${pre.time}"></label></div>
    <label>Observação <input name="note" maxlength="500"></label><button class="primary">Salvar atendimento</button></form>`);
  const form = $('form', d);
  maskPhone(form.elements.phone);
  form.elements.name.addEventListener('change', (e) => {
    const c = clients.filter((x) => x.name === e.target.value);
    if (c.length === 1) form.elements.phone.value = fmt.phone(c[0].phone);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button', form), async () => {
      const x = Object.fromEntries(new FormData(form));
      await admin('/appointments', 'POST', { ...x, service_id: +x.service_id, start: `${x.date}T${x.time}` });
      d.close(); onDone?.(); S.date = x.date; S.lastId = null;
      toast('Atendimento marcado.');
      await tab('agenda');
    });
  });
}

function openAppt(a) {
  const msg = a.status === 'scheduled'
    ? `Olá, ${firstName(a.name)}! Aqui é da ${S.info.business.name}. Podemos confirmar seu horário de ${a.service}, ${fmt.long(a.start)}, às ${fmt.time(a.start)}? Detalhes: ${siteUrl(`/?a=${a.token}`)}`
    : `Olá, ${firstName(a.name)}! Aqui é da ${S.info.business.name}. Lembrete do seu horário de ${a.service}, ${fmt.long(a.start)}, às ${fmt.time(a.start)}. Detalhes: ${siteUrl(`/?a=${a.token}`)}`;
  const next = [['confirmed', 'Confirmar'], ['done', 'Marcar como realizado'], ['no_show', 'Faltou'], ['cancelled', 'Cancelar']].filter(([s]) => s !== a.status);
  const d = dialog(html`<h2>${a.name}</h2>
    <p class="summary"><strong>${a.service}</strong><br>${fmt.long(a.start)}, ${fmt.time(a.start)} às ${fmt.time(a.end)}<br>${STATUS[a.status]}${a.origin === 'online' && ', marcado pelo site ou app'}</p>
    ${a.booked_name !== a.name && html`<p>Agendado em nome de ${a.booked_name}.</p>`}${a.note && html`<p>“${a.note}”</p>`}
    <a class="primary" target="_blank" rel="noopener" href="${whatsapp(a.phone, msg)}">${a.status === 'scheduled' ? 'Pedir confirmação no WhatsApp' : 'Enviar lembrete no WhatsApp'}</a>
    <div class="actions">${next.map(([s, label]) => html`<button class="secondary" data-status="${s}">${label}</button>`)}</div>
    <form class="move"><div class="pair"><label>Dia <input type="date" name="date" required value="${a.start.slice(0, 10)}"></label><label>Hora <input type="time" name="time" required value="${fmt.time(a.start)}"></label></div><button class="secondary">Remarcar</button></form>`);
  $$('[data-status]', d).forEach((b) => { b.onclick = () => {
    if (b.dataset.status === 'cancelled' && !confirm('Cancelar este atendimento?')) return;
    busy(b, async () => {
      await admin(`/appointments/${a.id}`, 'PATCH', { status: b.dataset.status });
      d.close();
      if (b.dataset.status === 'cancelled') await offerSlot(a);
      await refresh();
    });
  }; });
  $('.move', d).addEventListener('submit', (e) => {
    e.preventDefault();
    const x = Object.fromEntries(new FormData(e.target));
    busy($('button', e.target), async () => { await admin(`/appointments/${a.id}`, 'PATCH', { start: `${x.date}T${x.time}` }); d.close(); S.date = x.date; toast('Atendimento remarcado.'); await refresh(); });
  });
}

// Vaga aberta: mostra primeiro quem pediu justamente aquele dia ou período.
async function offerSlot(a) {
  if (a.start <= S.agenda.now) return;
  const { waitlist } = await admin('/radar');
  const list = waitlist.map((w) => { const p = parseWhen(w.preference, w.created.slice(0, 10)); return { ...w, fit: !!understood(p) && matches(p, a.start) }; })
    .sort((x, y) => y.fit - x.fit).slice(0, 6);
  if (!list.length) { toast('Atendimento cancelado.'); return; }
  dialog(html`<h2>Vaga aberta</h2><p>${fmt.long(a.start)}, às ${fmt.time(a.start)}. Quem está esperando:</p><ul class="rows">${list.map((w) => html`<li><div><b>${w.name}</b>
    <span>${w.fit ? 'Combina com o pedido: ' : ''}${w.preference || w.service}</span></div><a class="${w.fit ? 'primary' : 'secondary'}" target="_blank" rel="noopener"
    href="${whatsapp(w.phone, `Olá, ${firstName(w.name)}! Aqui é da ${S.info.business.name}. Abriu uma vaga ${fmt.long(a.start)}, às ${fmt.time(a.start)}. Quer ficar com ela?`)}">Chamar</a></li>`)}</ul>`);
}

function blockDialog() {
  const d = dialog(html`<h2>Bloquear período</h2><form>
    <div class="pair"><label>De <input type="datetime-local" name="start" required value="${S.date}T09:00"></label><label>Até <input type="datetime-local" name="end" required value="${S.date}T18:00"></label></div>
    <label>Motivo <input name="reason" maxlength="120" placeholder="Curso, folga, almoço"></label><button class="primary">Bloquear</button></form>`);
  $('form', d).addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button', e.target), async () => { await admin('/blocks', 'POST', Object.fromEntries(new FormData(e.target))); d.close(); await refresh(); });
  });
}

async function clientDialog(c) {
  const history = await admin(`/clients/${c.id}/history`);
  const d = dialog(html`<h2>${c.name}</h2><form>
    <div class="pair"><label>Nome <input name="name" required maxlength="80" value="${c.name}"></label><label>WhatsApp <input name="phone" type="tel" required value="${fmt.phone(c.phone)}"></label></div>
    <label>Anotações <textarea name="notes" rows="5" maxlength="5000">${c.notes}</textarea></label><button class="primary">Salvar</button></form>
    <h3>Histórico</h3>${history.length ? html`<ul class="rows">${history.map((a) => html`<li><div><b>${fmt.full(a.start)} às ${fmt.time(a.start)}</b><span>${a.service}, ${STATUS[a.status].toLowerCase()}</span></div></li>`)}</ul>` : html`<p class="empty">Sem atendimentos.</p>`}
    <button class="link danger" id="erase">Excluir cliente e histórico</button>`);
  maskPhone($('form', d).elements.phone);
  $('form', d).addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button', e.target), async () => { await admin(`/clients/${c.id}`, 'PATCH', Object.fromEntries(new FormData(e.target))); d.close(); toast('Cliente salvo.'); await tab('clientes'); });
  });
  $('#erase', d).onclick = (e) => { if (confirm(`Excluir ${c.name}, com todo o histórico e os horários marcados? Não dá para desfazer.`)) busy(e.target, async () => { await admin(`/clients/${c.id}`, 'DELETE'); d.close(); toast('Cliente excluído.'); await tab('clientes'); }); };
}

function serviceDialog(s) {
  const d = dialog(html`<h2>${s ? 'Editar serviço' : 'Novo serviço'}</h2><form>
    <label>Nome <input name="name" required maxlength="80" value="${s?.name}"></label><label>Descrição <textarea name="description" rows="2" maxlength="300">${s?.description}</textarea></label>
    <div class="pair"><label>Duração (min) <input type="number" name="duration" required min="5" max="600" value="${s?.duration ?? 60}"></label>
      <label>Preço (R$) <input name="price" inputmode="decimal" placeholder="Não mostrar" value="${s?.price_cents != null && (s.price_cents / 100).toFixed(2).replace('.', ',')}"></label></div>
    <label>Convidar para voltar após (dias) <input type="number" name="return_days" min="0" max="730" value="${s?.return_days ?? 0}"></label>
    <label class="check"><input type="checkbox" name="active" ${(!s || s.active) && 'checked'}><span>Aparece no agendamento</span></label><button class="primary">Salvar serviço</button></form>`);
  $('form', d).addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button', e.target), async () => {
      const x = Object.fromEntries(new FormData(e.target));
      const price = x.price.trim().replace(/[R$\s]/g, '');
      const value = +(price.includes(',') ? price.replace(/\./g, '').replace(',', '.') : price);
      if (Number.isNaN(value)) throw new Error('Confira o preço, por exemplo 150,00.');
      await admin(`/services${s ? `/${s.id}` : ''}`, s ? 'PATCH' : 'POST', { name: x.name, description: x.description, duration: +x.duration,
        return_days: +x.return_days, active: !!x.active, price_cents: price ? Math.round(value * 100) : null });
      d.close(); await tab('ajustes');
    });
  });
}

root.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) {
    const lane = e.target.closest('[data-lane]');
    if (lane) {
      const t = Math.round((+lane.dataset.lo + (e.clientY - lane.getBoundingClientRect().top) / PX) / 15) * 15;
      apptDialog({ date: lane.dataset.lane, time: hhmm(Math.min(t, 1425)) });
    }
    return;
  }
  const x = b.dataset;
  const move = (date) => { S.date = date; busy(null, refresh); };
  if (x.tab) tab(x.tab);
  else if (x.move) move(x.move === '0' ? S.today : plusDays(S.date, +x.move * (wide.matches ? 7 : 1)));
  else if (x.day) move(x.day);
  else if (x.open) openAppt((S.tab === 'radar' ? S.pending : S.agenda.appointments).find((a) => a.id === +x.open));
  else if (x.client) busy(b, () => clientDialog(S.clients.find((c) => c.id === +x.client)));
  else if (x.svc) serviceDialog(S.services.find((s) => s.id === +x.svc));
  else if (x.unwait) busy(b, async () => { await admin(`/waitlist/${x.unwait}`, 'DELETE'); await tab('radar'); });
  else if (x.blockid && confirm('Liberar este período?')) busy(b, async () => { await admin(`/blocks/${x.blockid}`, 'DELETE'); await refresh(); });
});

registerWorker();
boot().catch((e) => { if (e.status !== 401) { login(); toast(e.message, true); } });

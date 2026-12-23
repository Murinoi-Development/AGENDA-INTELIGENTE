import { $, $$, html, raw, render, api, store, fmt, toast, busy, maskPhone, whatsapp, siteUrl, inApp, registerWorker, firstName, same } from './ui.js';
import { parseWhen, resolveDate, plusDays, dow, norm, findServices, onlyName } from './parse.js';
import { symbol } from './brand.js';
import { onBack } from './voltar.js';
import { S, STATUS, hooks, admin, dialog } from './painel.js';
import { apptDialog, openAppt, confirmMove, caixaView } from './atender.js';
import { commandDialog, micButton } from './comando.js';
import { servicosView } from './servicos.js';

const root = $('#root');
const PX = 1.15; // pixels por minuto
const wide = matchMedia('(min-width: 860px)');
const min = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// ---------- entrada ----------
function login() {
  S.agenda = null;
  render(root, html`<main class="login">
    ${raw(symbol(1))}<h1>Painel da agenda</h1>
    <form><label>E-mail <input name="email" type="email" required autocomplete="username"></label>
      <label>Senha <input name="password" type="password" required autocomplete="current-password"></label>
      <button class="primary">Entrar</button></form>
    <a class="link" href="${inApp ? './index.html' : './'}">Ir para o agendamento</a></main>`);
  $('form').addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button', e.target), async () => {
      const r = await api('/login', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      if (r.token) store.set('session', r.token);
      await boot();
    });
  });
}

const TABS = [['agenda', 'Agenda'], ['clientes', 'Clientes'], ['servicos', 'Serviços'], ['caixa', 'Caixa'], ['radar', 'Radar'], ['ajustes', 'Ajustes']];
function shell() {
  render(root, html`<div class="panel">
    <nav class="tabs">${raw(symbol(1))}${TABS.map(([id, label]) => html`<button data-tab="${id}">${label}<i id="n-${id}"></i></button>`)}</nav>
    <main id="view"></main>${micButton}</div>`);
  $('#command').onclick = commandDialog;
}
async function boot() {
  const [info, services] = await Promise.all([api('/info'), admin('/services')]);
  Object.assign(S, { info, services, sizes: info.sizes, today: info.today, date: S.date || info.today });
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
  servicos: () => servicosView($('#view')),
  caixa: () => caixaView($('#view')),
  async agenda() {
    render($('#view'), html`
      <form class="quick"><label><span class="sr">Agendamento rápido</span>
        <input name="q" autocomplete="off" placeholder="Agende escrevendo: Ana sexta 14h corte e escova"></label><button class="primary">Agendar</button></form>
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
      ${r.messages.length > 0 && html`<section><h2>Recados</h2><ul class="rows">${r.messages.map((m) => html`<li><div><b>${m.name}</b><span>${m.text}</span></div>
        <div class="row-actions">${wa(m, `Olá, ${firstName(m.name)}! Aqui é da ${S.info.business.name}. Recebi seu recado: “${m.text}”. `, 'Responder')}<button class="link" data-heard="${m.id}">Resolvido</button></div></li>`)}</ul></section>`}
      <section><h2>A confirmar</h2>${r.pending.length ? html`<ul class="rows">${r.pending.map((a) =>
        row(a, `${a.service}, ${fmt.weekday(a.start)} ${fmt.short(a.start)} às ${fmt.time(a.start)}`, html`<button class="secondary" data-open="${a.id}">Abrir</button>`))}</ul>`
        : html`<p class="empty">Tudo confirmado.</p>`}</section>
      ${r.unclosed.length > 0 && html`<section><h2>Já aconteceu?</h2><p class="hint">O horário passou e falta concluir ou marcar falta.</p><ul class="rows">${r.unclosed.map((a) =>
        row(a, `${a.service}, ${fmt.weekday(a.start)} ${fmt.short(a.start)} às ${fmt.time(a.start)}`, html`<button class="secondary" data-open="${a.id}">Abrir</button>`))}</ul></section>`}
      <section><h2>Hora de voltar</h2>${r.returns.length ? html`<ul class="rows">${r.returns.map((c) =>
        row(c, `${c.service} em ${fmt.short(c.last_visit)}, retorno ideal ${fmt.short(c.due)}`,
          wa(c, `Olá, ${firstName(c.name)}! Aqui é da ${S.info.business.name}. Já está na época do seu retorno de ${c.service}. Quer escolher um horário? ${siteUrl('/')}`, 'Convidar')))}</ul>`
        : html`<p class="empty">Quem passar do prazo de retorno sem horário marcado aparece aqui.</p>`}</section>
      ${r.questions.length > 0 && html`<section><h2>O atendente não soube responder</h2><p class="hint">Responda uma vez e ele passa a saber.</p><ul class="rows">${r.questions.map((x) => html`<li><div><b>${x.text}</b><span>${fmt.short(x.at)}${x.times > 1 && `, ${x.times} vezes`}</span></div>
        <div class="row-actions"><button class="secondary" data-teach="${x.id}">Responder</button><button class="link" data-drop="${x.id}">Ignorar</button></div></li>`)}</ul></section>`}
      <section><h2>Lista de espera</h2>${r.waitlist.length ? html`<ul class="rows">${r.waitlist.map((w) =>
        row(w, `${w.service}${w.preference ? `, prefere ${w.preference}` : ''}`,
          html`${wa(w, `Olá, ${firstName(w.name)}! Aqui é da ${S.info.business.name}. Abriu uma vaga para ${w.service}. Ainda tem interesse?`, 'Chamar')}
          <button class="secondary" data-unwait="${w.id}">Remover</button>`))}</ul>`
        : html`<p class="empty">Ninguém esperando vaga.</p>`}</section>`);
    $$('[data-teach]').forEach((b) => { b.onclick = () => { const x = r.questions.find((y) => y.id === +b.dataset.teach); faqDialog({ phrases: [x.text], question: x.id }); }; });
    $$('[data-heard]').forEach((b) => { b.onclick = () => busy(b, async () => { await admin(`/messages/${b.dataset.heard}`, 'DELETE'); await refresh(); }); });
    $$('[data-drop]').forEach((b) => { b.onclick = () => busy(b, async () => { await admin(`/questions/${b.dataset.drop}`, 'DELETE'); await refresh(); }); });
    S.pending = [...r.pending, ...r.unclosed];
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
    const [cfg, mirror, bot, server] = await Promise.all([admin('/settings'), admin('/mirror'), admin('/attendant'), api('/health')]);
    if (S.tab !== 'ajustes') return;
    const names = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
    const num = (name, label, v, lo, hi) => html`<label>${label} <input type="number" required name="${name}" value="${v}" min="${lo}" max="${hi}"></label>`;
    render($('#view'), html`<h1>Ajustes</h1>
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
      <section><h2>Atendente virtual</h2>
        <p>Conversa com as clientes no site e no app: marca, troca e cancela horários, informa preços e expediente. Para outras dúvidas, usa só o que você ensinar.</p>
        <p class="hint">${bot.ai ? `Conversa com inteligência artificial ligada. Hoje: ${bot.usage.messages} ${bot.usage.messages === 1 ? 'mensagem' : 'mensagens'}. ${bot.free ? `Cota grátis usada: ${Math.min(100, Math.round(bot.usage.units / bot.quota * 100))}%. Ela se renova às 21h; se acabar, a atendente segue pelas regras fixas, sem cobrança.` : `Gasto estimado neste mês: US$ ${bot.usage.month_usd.toFixed(2).replace('.', ',')}.`}` : 'Respondendo por regras fixas. Com a inteligência artificial ligada no servidor, ela conversa de forma natural e entende comandos livres.'}</p>
        <form id="bot"><label class="check"><input type="checkbox" name="enabled" ${bot.enabled && 'checked'}><span>Mostrar no agendamento</span></label>
          <label>Nome <input name="name" required maxlength="40" value="${bot.name}"></label>
          ${bot.ai && num('daily', 'Limite de mensagens com IA por dia', bot.daily, 0, 5000)}<button class="secondary fit">Salvar atendente</button></form>
        ${bot.faq.length > 0 && html`<ul class="rows">${bot.faq.map((f, i) => html`<li><button class="row-main" data-faq="${i}"><b>${f.phrases[0]}</b><span>${f.answer}</span></button></li>`)}</ul>`}
        ${IDEAS.some((x) => !bot.faq.some((f) => f.phrases.some((y) => norm(y) === norm(x[0])))) && html`<p class="hint">Dúvidas comuns para você responder:</p><div class="chips">${IDEAS.map((x, i) => !bot.faq.some((f) => f.phrases.some((y) => norm(y) === norm(x[0]))) && html`<button type="button" class="secondary" data-idea="${i}">${x[0]}</button>`)}</div>`}
        <button class="secondary" data-faq="-1">Nova resposta</button>
        ${bot.facts.length > 0 && html`<h3>Aprendido por voz</h3><ul class="rows">${bot.facts.map((f, i) => html`<li><div>${f}</div><button class="link danger" data-forget="${i}">Esquecer</button></li>`)}</ul>`}
        ${bot.learned.length > 0 && html`<h3>Comandos que a assistente aprendeu</h3><ul class="rows">${bot.learned.map((l) => html`<li><div><b>“${l.phrase}”</b><br>${l.action}</div><button class="link danger" data-unlearn="${l.id}">Esquecer</button></li>`)}</ul>`}
        ${bot.voice && voiceLines(bot.voice)}</section>
      <section><h2>Agenda no calendário do celular</h2>
        <p>Assine este endereço no Google Agenda ou no Calendário do iPhone para ver os atendimentos junto com seus compromissos. Quem tiver o link vê os nomes, então não compartilhe.</p>
        <div class="copy"><input readonly id="feed" aria-label="Endereço do calendário" value="${siteUrl(cfg.feed)}"><button class="secondary" id="copy">Copiar</button></div>
        <button class="link" id="rotate">Gerar outro link e desativar este</button></section>
      ${!inApp && html`<section><h2>Avisos neste aparelho</h2>
        <p>Receba um aviso quando alguém agendar, cancelar ou entrar na lista de espera. No iPhone, primeiro adicione o painel à Tela de Início.</p>
        <button class="secondary" id="push">Ativar avisos</button></section>
      <section><h2>Cópia de segurança</h2>
        <p>O servidor guarda uma cópia por dia, por 14 dias. Baixe uma de vez em quando para ter os dados fora dele. O arquivo contém dados das clientes, então guarde em local seguro.</p>
        <a class="secondary" href="${siteUrl('/api/admin/backup')}" download>Baixar cópia agora</a></section>`}
      <section><h2>Senha</h2><form id="pass"><div class="pair"><label>Senha atual <input type="password" name="current" required autocomplete="current-password"></label>
        <label>Nova senha <input type="password" name="next" required minlength="10" autocomplete="new-password"></label></div><button class="secondary">Trocar senha</button></form></section>
      <div class="actions"><a class="secondary" href="${inApp ? './index.html?site' : './'}">Ver como cliente</a><button class="secondary" id="logout">Sair do painel</button></div>
      ${server.version && html`<p class="hint">Versão no servidor: ${server.version}</p>`}`);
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
    $('#bot').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target.elements;
      busy($('button', e.target), async () => { await admin('/attendant', 'PUT', { ...bot, enabled: f.enabled.checked, name: f.name.value, ...(f.daily && { daily: +f.daily.value }) }); toast('Atendente salvo.'); });
    });
    $$('[data-faq]').forEach((b) => { b.onclick = () => faqDialog({ index: +b.dataset.faq }); });
    $$('[data-unlearn]').forEach((b) => { b.onclick = () => busy(b, async () => { await admin(`/learned/${b.dataset.unlearn}`, 'DELETE'); await refresh(); }); });
    $$('[data-forget]').forEach((b) => { b.onclick = () => busy(b, async () => { await admin('/attendant', 'PUT', { ...bot, facts: bot.facts.filter((_, i) => i !== +b.dataset.forget) }); await refresh(); }); });
    $$('[data-idea]').forEach((b) => { b.onclick = () => faqDialog({ phrases: IDEAS[+b.dataset.idea] }); });
    $('#mirror-key').onclick = (e) => {
      if (mirror.hasKey && !confirm('O espelho já está ligado. Se criar outra chave, ele para até você rodar bash deploy/ligar-gpu.sh chave no servidor. Continuar?')) return;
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
        ${a.appointments.filter((x) => x.start.slice(0, 10) === d).map((x) => html`<button class="appt ${x.status}${x.started && x.status !== 'done' && ' working'}" data-open="${x.id}" style="${box(d, x)}">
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
  if (document.hidden || S.tab !== 'agenda' || !S.agenda || drag) return;
  try { const next = await loadAgenda(); if (S.agenda && next.from === range()[0]) { S.agenda = next; const x = $('.days')?.scrollLeft; grid(); if (x != null) $('.days').scrollLeft = x; } } catch { /* tenta de novo no próximo ciclo */ }
}, 20000);
wide.addEventListener('change', () => { if (S.agenda && S.tab === 'agenda') refresh().catch(() => {}); });

// ---------- diálogos ----------
function quickAdd(input) {
  const w = parseWhen(input.value, S.today);
  let rest = w.rest;
  const active = S.services.filter((s) => s.active);
  const { services, size, rest: left } = findServices(rest, active, active.some((s) => s.sized) ? S.sizes : []);
  rest = onlyName(left);
  apptDialog({ name: rest, date: resolveDate(w, S.today) || S.date, time: w.time || '', services, size }, () => { input.value = ''; });
}

// A primeira frase vira o título; as demais são outros jeitos de perguntar a mesma coisa.
/** Situação da voz na GPU: onde rodou e como foi o último teste. */
function voiceLines({ last, test }) {
  const when = (at) => `${fmt.short(at)} às ${fmt.time(at)}`, off = last && Object.entries(last.on).filter(([, v]) => !v).map(([k]) => k);
  return html`<div class="voice"><h3>Voz da assistente</h3>
    <p class="hint">${last ? `Ligada pela última vez em ${when(last.at)}${last.card ? `, na ${last.card}` : ''}. ${off.length ? `Fora da placa, no processador: ${off.join(' e ')}.` : 'Cérebro, ouvido e fala na placa.'} Levou ${last.seconds} s para carregar.` : 'Ainda não foi usada desde a última atualização.'}</p>
    ${test && html`<p class="hint">${test.passed ? `Último teste aprovado em ${when(test.at)}${test.card ? `, na ${test.card}` : ''}.` : `Último teste reprovado em ${when(test.at)}: ${test.reason} A versão anterior continua no ar.`}</p>`}</div>`;
}
const IDEAS = [
  ['Quais as formas de pagamento?', 'Aceita cartão?', 'Aceita pix?', 'Pode parcelar?', 'Posso pagar em dinheiro?'],
  ['Tem estacionamento?', 'Onde posso estacionar?', 'Tem vaga para carro?'],
  ['E se eu me atrasar?', 'Vou chegar atrasada', 'Qual a tolerância de atraso?'],
  ['Preciso ir com o cabelo lavado?', 'Posso ir com cabelo sujo?', 'Como devo me preparar?'],
  ['Quais produtos vocês usam?', 'Qual a marca dos produtos?'],
  ['Posso levar criança ou acompanhante?', 'Posso levar meu filho?'],
];
async function faqDialog({ index = -1, phrases = [], question }) {
  const bot = await admin('/attendant'), old = bot.faq[index];
  const d = dialog(html`<h2>${old ? 'Editar resposta' : 'Nova resposta'}</h2><form>
    <label>Perguntas <small>uma por linha, do jeito que as clientes escrevem</small><textarea name="phrases" rows="4" required maxlength="1000">${(old?.phrases ?? phrases).join('\n')}</textarea></label>
    <label>Resposta <textarea name="answer" rows="3" required maxlength="600">${old?.answer}</textarea></label><button class="primary">Salvar resposta</button></form>
    ${old && html`<button class="link danger" id="erase">Excluir resposta</button>`}`);
  const store = async (faq) => { await admin('/attendant', 'PUT', { ...bot, faq }); d.close(); await refresh(); };
  $('form', d).addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target.elements, item = { phrases: f.phrases.value.split('\n').map((x) => x.trim()).filter(Boolean), answer: f.answer.value };
    busy($('button', e.target), async () => {
      const faq = [...bot.faq];
      if (old) faq[index] = item; else faq.push(item);
      await admin('/attendant', 'PUT', { ...bot, faq });
      if (question) await admin(`/questions/${question}`, 'DELETE');
      d.close(); toast('O atendente já sabe responder.'); await refresh();
    });
  });
  $('#erase', d)?.addEventListener('click', (e) => { if (confirm('Excluir esta resposta?')) busy(e.target, () => store(bot.faq.filter((_, i) => i !== index))); });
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

hooks.client = async (id) => clientDialog((await admin('/clients')).find((c) => c.id === id));
async function clientDialog(c) {
  const history = await admin(`/clients/${c.id}/history`);
  const done = history.filter((a) => a.status === 'done'), last = done.find((a) => a.record);
  const d = dialog(html`<h2>${c.name}</h2>
    <p class="summary">${c.visits} ${c.visits === 1 ? 'visita' : 'visitas'}${c.spent_cents > 0 && ` · ${fmt.money(c.spent_cents)} no total · ${fmt.money(Math.round(c.spent_cents / Math.max(1, c.visits)))} por visita`}${c.no_shows > 0 && ` · ${c.no_shows} ${c.no_shows === 1 ? 'falta' : 'faltas'}`}
      ${last && html`<br>Da última vez: ${last.record}`}</p>
    <div class="actions"><button class="primary" id="again">Marcar horário</button><a class="secondary" target="_blank" rel="noopener" href="${whatsapp(c.phone, `Olá, ${firstName(c.name)}! Aqui é da ${S.info.business.name}.`)}">WhatsApp</a></div><form>
    <div class="pair"><label>Nome <input name="name" required maxlength="80" value="${c.name}"></label><label>WhatsApp <input name="phone" type="tel" required value="${fmt.phone(c.phone)}"></label></div>
    <label>Anotações <textarea name="notes" rows="5" maxlength="5000">${c.notes}</textarea></label><button class="primary">Salvar</button></form>
    <h3>Histórico</h3>${history.length ? html`<ul class="rows">${history.map((a) => html`<li><div><b>${fmt.full(a.start)} às ${fmt.time(a.start)}</b><span>${a.service}, ${STATUS[a.status].toLowerCase()}${a.price_cents > 0 && `, ${fmt.money(a.price_cents)}`}</span>${a.record && html`<p class="record">${a.record}</p>`}</div></li>`)}</ul>` : html`<p class="empty">Sem atendimentos.</p>`}
    <button class="link danger" id="erase">Excluir cliente e histórico</button>`);
  maskPhone($('form', d).elements.phone);
  $('form', d).addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button', e.target), async () => { await admin(`/clients/${c.id}`, 'PATCH', Object.fromEntries(new FormData(e.target))); d.close(); toast('Cliente salvo.'); await refresh(); });
  });
  // Repete o último combo como ponto de partida.
  $('#again', d).onclick = () => apptDialog({ name: c.name, phone: c.phone, services: done[0]?.services ?? [], size: done[0]?.size, date: S.today, time: '' });
  $('#erase', d).onclick = (e) => { if (confirm(`Excluir ${c.name}, com todo o histórico e os horários marcados? Não dá para desfazer.`)) busy(e.target, async () => { await admin(`/clients/${c.id}`, 'DELETE'); d.close(); toast('Cliente excluído.'); await refresh(); }); };
}

// ---------- arrastar para remarcar ----------
// No mouse, basta puxar; no toque, segure um instante para não atrapalhar a rolagem.
let drag = null, dropped = 0;
root.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.appt');
  const a = el && e.button === 0 && S.agenda?.appointments.find((x) => x.id === +el.dataset.open);
  if (!a || !['scheduled', 'confirmed'].includes(a.status) || a.started) return;
  drag = { a, el, x: e.clientX, y: e.clientY, grab: e.clientY - el.getBoundingClientRect().top, on: false, touch: e.pointerType !== 'mouse' };
  if (drag.touch) drag.timer = setTimeout(() => { if (drag) lift(); }, 380);
});
const lift = () => { drag.on = true; drag.el.classList.add('lifted'); navigator.vibrate?.(15); };
const drop = () => { if (!drag) return; clearTimeout(drag.timer); drag.el.classList.remove('lifted'); drag.ghost?.remove(); drag = null; };
addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (!drag.on) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 7) return;
    if (drag.touch) { drop(); return; }
    lift();
  }
  const lane = document.elementsFromPoint(e.clientX, e.clientY).find((n) => n.matches?.('[data-lane]'));
  if (!lane) return;
  const lo = +lane.dataset.lo, y = e.clientY - drag.grab - lane.getBoundingClientRect().top;
  const m = Math.max(lo, Math.min(1425, Math.round((lo + y / PX) / 15) * 15));
  drag.start = `${lane.dataset.lane}T${hhmm(m)}`;
  drag.ghost ??= Object.assign(document.createElement('div'), { className: 'ghost' });
  drag.ghost.textContent = hhmm(m);
  drag.ghost.style.cssText = `top:${(m - lo) * PX}px;height:${drag.el.style.height}`;
  if (drag.ghost.parentNode !== lane) lane.append(drag.ghost);
});
addEventListener('pointerup', () => {
  if (!drag) return;
  const { on, a, start } = drag;
  if (on) dropped = Date.now(); // o clique que vem em seguida não deve abrir o atendimento
  drop();
  if (on && start && start !== a.start) confirmMove(a, start);
});
addEventListener('pointercancel', drop);
addEventListener('keydown', (e) => { if (e.key === 'Escape') drop(); });
root.addEventListener('touchmove', (e) => { if (drag?.on) e.preventDefault(); }, { passive: false });
root.addEventListener('contextmenu', (e) => { if (e.target.closest('.appt') && matchMedia('(pointer: coarse)').matches) e.preventDefault(); });

root.addEventListener('click', (e) => {
  if (Date.now() - dropped < 60) return;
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
  else if (x.unwait) busy(b, async () => { await admin(`/waitlist/${x.unwait}`, 'DELETE'); await tab('radar'); });
  else if (x.blockid && confirm('Liberar este período?')) busy(b, async () => { await admin(`/blocks/${x.blockid}`, 'DELETE'); await refresh(); });
});

Object.assign(hooks, { login, refresh, tab });
registerWorker();
onBack(() => {
  if ($('.login')) { location.href = './index.html'; return true; }
  if (S.tab === 'agenda') return false;
  tab('agenda'); return true;
});
boot().catch((e) => { if (e.status !== 401) { login(); toast(e.message, true); } });

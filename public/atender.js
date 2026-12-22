// Tudo sobre um atendimento: marcar, modificar, atender, receber e o caixa.
import { $, $$, html, render, fmt, toast, busy, maskPhone, whatsapp, siteUrl, firstName, same } from './ui.js';
import { parseWhen, matches, understood, plusDays } from './parse.js';
import { METHODS } from './pricing.js';
import { S, STATUS, hooks, admin, dialog, cents, reais, price, servicePicker, freeSlots } from './painel.js';

const hello = (a) => `Olá, ${firstName(a.name)}! Aqui é da ${S.info.business.name}.`;
const when = (start) => `${fmt.long(start)}, às ${fmt.time(start)}`;
const link = (phone, message, label, kind = 'secondary') => html`<a class="${kind}" target="_blank" rel="noopener" href="${whatsapp(phone, message)}">${label}</a>`;

// ---------- marcar ----------
export async function apptDialog(pre = {}, onDone) {
  const clients = await admin('/clients').catch((e) => { toast(e.message, true); return null; });
  if (!clients) return;
  const known = pre.name && clients.filter((c) => same(c.name, pre.name));
  const one = pre.phone ? { name: pre.name, phone: pre.phone } : known?.length === 1 ? known[0] : null;
  const d = dialog(html`<h2>Novo atendimento</h2><form>
    <label>Cliente <input name="name" required maxlength="80" list="known" autocomplete="off" value="${one?.name ?? pre.name}"></label>
    <datalist id="known">${clients.map((c) => html`<option value="${c.name}">${fmt.phone(c.phone)}</option>`)}</datalist>
    <label>WhatsApp com DDD <input name="phone" type="tel" required value="${one && fmt.phone(one.phone)}"></label>
    <div class="services"></div><p class="total" role="status"></p>
    <div class="pair"><label>Dia <input type="date" name="date" required value="${pre.date}"></label><label>Hora <input type="time" name="time" required value="${pre.time}"></label></div>
    <button type="button" class="link" id="free">Ver horários livres</button><div class="free"></div>
    <label>Valor combinado (R$) <input name="price" inputmode="decimal" placeholder="A combinar"></label>
    <label>Observação <input name="note" maxlength="500"></label><button class="primary">Salvar atendimento</button></form>`);
  const form = $('form', d), f = form.elements;
  maskPhone(f.phone);
  const picker = servicePicker($('.services', d), { chosen: pre.services ?? [], size: pre.size, onChange: (q) => { total(d, q); f.price.value = reais(q.price_cents); $('.free', d).replaceChildren(); } });
  slotPicker(d, form, picker);
  f.name.addEventListener('change', (e) => {
    const c = clients.filter((x) => x.name === e.target.value);
    if (c.length === 1) f.phone.value = fmt.phone(c[0].phone);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button.primary', form), async () => {
      const { services, size } = chosen(picker);
      await admin('/appointments', 'POST', { name: f.name.value, phone: f.phone.value, note: f.note.value, services, size, price_cents: cents(f.price.value), start: `${f.date.value}T${f.time.value}` });
      d.close(); onDone?.(); S.date = f.date.value; S.lastId = null;
      toast('Atendimento marcado.');
      await hooks.tab('agenda');
    });
  });
}
const total = (d, q) => { $('.total', d).textContent = q.services.length ? `${fmt.duration(q.duration)} · ${price(q.price_cents)}` : ''; };
function chosen(picker) {
  const q = picker.read();
  if (!q.services.length) throw new Error('Escolha ao menos um procedimento.');
  return q;
}
/** Amostra espalhada pelo dia, do primeiro ao último horário. */
const spread = (list, n) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.round((i * (list.length - 1)) / (n - 1))]));
/** Mostra os próximos horários em que o conjunto de procedimentos cabe. */
function slotPicker(d, form, picker, ignore) {
  $('#free', d).onclick = (e) => busy(e.target, async () => {
    const from = form.elements.date.value >= S.today ? form.elements.date.value : S.today;
    const days = await freeSlots(chosen(picker), from, ignore);
    const picks = days.slice(0, 4).map((x) => ({ date: x.date, times: spread(x.slots, 5) }));
    render($('.free', d), picks.length ? picks.map((x) => html`<div><span>${fmt.weekday(x.date)}, ${fmt.short(x.date)}</span>${x.times.map((t) =>
      html`<button type="button" data-slot="${x.date}T${t.time}">${t.time}</button>`)}</div>`) : html`<p class="empty">Nada livre nas próximas duas semanas.</p>`);
    $$('[data-slot]', d).forEach((b) => { b.onclick = () => {
      [form.elements.date.value, form.elements.time.value] = b.dataset.slot.split('T');
      $$('[data-slot]', d).forEach((o) => o.setAttribute('aria-pressed', o === b));
    }; });
  });
}

// ---------- abrir ----------
export function openAppt(a) {
  const reminder = a.status === 'scheduled'
    ? `${hello(a)} Podemos confirmar seu horário de ${a.service}, ${when(a.start)}? Detalhes: ${siteUrl(`/?a=${a.token}`)}`
    : `${hello(a)} Lembrete do seu horário de ${a.service}, ${when(a.start)}. Detalhes: ${siteUrl(`/?a=${a.token}`)}`;
  const open = ['scheduled', 'confirmed'].includes(a.status), working = open && a.started, due = (a.price_cents ?? 0) - a.paid_cents;
  const today = a.start.slice(0, 10) <= S.today;
  const actions = open ? [a.status === 'scheduled' && ['confirmed', 'Confirmar'], ['edit', 'Modificar'], ['no_show', 'Faltou'], ['cancelled', 'Cancelar']] : a.status === 'done' ? [['edit', 'Corrigir']] : [['confirmed', 'Reabrir horário']];
  const d = dialog(html`<h2>${a.name}</h2>
    <p class="summary"><strong>${a.service}</strong><br>${fmt.long(a.start)}, ${fmt.time(a.start)} às ${fmt.time(a.end)}<br>
      ${a.size && `Cabelo ${a.size.toLowerCase()} · `}${price(a.price_cents)}${a.paid_cents > 0 && ` · recebido ${fmt.money(a.paid_cents)}`}<br>
      ${working ? `Em atendimento desde ${fmt.time(a.started)}` : STATUS[a.status]}${a.origin === 'online' && ', marcado pelo site ou app'}</p>
    ${a.booked_name !== a.name && html`<p>Agendado em nome de ${a.booked_name}.</p>`}${a.note && html`<p>“${a.note}”</p>`}
    ${a.status === 'done' && a.record && html`<p class="record">${a.record}</p>`}<div id="pays"></div>
    ${open && (today || working) && html`<button class="primary" data-do="${working ? 'finish' : 'start'}">${working ? 'Concluir e receber' : 'Iniciar atendimento'}</button>`}
    ${a.status === 'done' && due > 0 && html`<button class="primary" data-do="receive">Receber ${fmt.money(due)}</button>`}
    ${open && !working && link(a.phone, reminder, a.status === 'scheduled' ? 'Pedir confirmação no WhatsApp' : 'Enviar lembrete no WhatsApp', today ? 'secondary' : 'primary')}
    ${open && today && !working && html`<button class="secondary" data-do="finish">Concluir sem cronometrar</button>`}
    <div class="actions">${actions.filter(Boolean).map(([s, label]) => html`<button class="secondary" data-do="${s}">${label}</button>`)}</div>
    <button class="link" data-do="client">Ficha da cliente</button>`);
  const patch = (body) => admin(`/appointments/${a.id}`, 'PATCH', body);
  const run = {
    edit: () => editAppt(a), finish: () => finishAppt(a), receive: () => receive(a, due), client: () => hooks.client(a.client_id),
    start: async () => { openAppt(await patch({ started: true, status: 'confirmed' })); toast('Atendimento iniciado.'); await hooks.refresh(); },
  };
  $$('[data-do]', d).forEach((b) => { b.onclick = () => {
    const x = b.dataset.do;
    if (x === 'cancelled' && !confirm('Cancelar este atendimento?')) return;
    busy(b, async () => {
      if (run[x]) return run[x]();
      await patch({ status: x, ...(x === 'no_show' && { started: false }) });
      d.close();
      if (x === 'cancelled') await offerSlot(a);
      await hooks.refresh();
    });
  }; });
  if (a.paid_cents > 0) busy(null, async () => {
    const pays = await admin(`/appointments/${a.id}/payments`);
    render($('#pays', d), html`<ul class="rows">${pays.map((p) => html`<li><div><b>${fmt.money(p.amount_cents)}</b><span>${METHODS[p.method]}, ${fmt.short(p.at)}</span></div><button class="link danger" data-unpay="${p.id}">Remover</button></li>`)}</ul>`);
    $$('[data-unpay]', d).forEach((b) => { b.onclick = () => confirm('Remover este pagamento do caixa?') && busy(b, async () => {
      await admin(`/payments/${b.dataset.unpay}`, 'DELETE'); d.close(); toast('Pagamento removido.'); await hooks.refresh();
    }); });
  });
}

// ---------- modificar ----------
function editAppt(a) {
  const d = dialog(html`<h2>Modificar atendimento</h2><p>${a.name}</p><form>
    <div class="services"></div>
    <div class="pair"><label>Duração (min) <input type="number" name="duration" required min="5" max="720" value="${(Date.parse(`${a.end}Z`) - Date.parse(`${a.start}Z`)) / 60000}"></label>
      <label>Valor (R$) <input name="price" inputmode="decimal" placeholder="A combinar" value="${reais(a.price_cents)}"></label></div>
    <div class="pair"><label>Dia <input type="date" name="date" required value="${a.start.slice(0, 10)}"></label><label>Hora <input type="time" name="time" required value="${fmt.time(a.start)}"></label></div>
    <button type="button" class="link" id="free">Ver horários livres</button><div class="free"></div>
    <label>Observação <input name="note" maxlength="500" value="${a.note}"></label>
    ${a.status === 'done' && html`<label>O que foi feito <textarea name="record" rows="3" maxlength="3000">${a.record}</textarea></label>`}
    <button class="primary">Salvar mudanças</button></form>`);
  const form = $('form', d), f = form.elements;
  let first = true, changed = false;
  const picker = servicePicker($('.services', d), { chosen: a.services, size: a.size, onChange: (q) => {
    // Ao abrir, mantém o tempo e o preço combinados; ao trocar procedimentos, recalcula.
    if (first) { first = false; return; }
    changed = true; f.duration.value = q.duration || ''; f.price.value = reais(q.price_cents);
  } });
  slotPicker(d, form, picker, a.id);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button.primary', form), async () => {
      const start = `${f.date.value}T${f.time.value}`, { services, size } = chosen(picker);
      const b = await admin(`/appointments/${a.id}`, 'PATCH', { start, duration: +f.duration.value, price_cents: cents(f.price.value), note: f.note.value,
        ...(changed && { services, size }), ...(f.record && { record: f.record.value }) });
      S.date = f.date.value;
      await hooks.refresh();
      if (b.start !== a.start && b.status !== 'done') moved(b); else { d.close(); toast('Mudanças salvas.'); }
    });
  });
}
const moved = (a) => dialog(html`<h2>Horário remarcado</h2><p class="summary"><strong>${a.name}</strong><br>${a.service}<br>${when(a.start)}</p>
  ${link(a.phone, `${hello(a)} Seu horário de ${a.service} ficou para ${when(a.start)}. Detalhes: ${siteUrl(`/?a=${a.token}`)}`, 'Avisar no WhatsApp', 'primary')}`);

/** Soltou o atendimento em outro lugar da agenda. */
export function confirmMove(a, start) {
  const d = dialog(html`<h2>Remarcar ${firstName(a.name)}?</h2><p>De ${when(a.start)}<br>para <b>${when(start)}</b></p><button class="primary">Remarcar</button>`);
  $('.primary', d).onclick = (e) => busy(e.target, async () => {
    const b = await admin(`/appointments/${a.id}`, 'PATCH', { start });
    await hooks.refresh(); moved(b);
  });
}

// ---------- concluir e receber ----------
const methods = (name = 'method') => html`<div class="chips" role="radiogroup" aria-label="Forma de pagamento">${Object.entries(METHODS).map(([id, label], i) =>
  html`<label class="chip"><input type="radio" name="${name}" value="${id}" ${i === 0 && 'checked'}><span>${label}</span></label>`)}</div>`;

function finishAppt(a) {
  const d = dialog(html`<h2>Concluir atendimento</h2><p>${a.name}, ${a.service}</p><form>
    <label>O que foi feito <textarea name="record" rows="3" maxlength="3000" placeholder="Produtos, fórmula, tempo de pausa, como o cabelo reagiu">${a.record}</textarea></label>
    <label>Valor final (R$) <input name="price" inputmode="decimal" required value="${reais(a.price_cents)}"></label>
    <fieldset><legend>Recebimento</legend><div id="parts"></div><button type="button" class="link" id="split">Dividir em outra forma</button></fieldset>
    <p class="total" role="status"></p><button class="primary">Concluir</button></form>`);
  const form = $('form', d), f = form.elements, parts = $('#parts', d);
  let n = 0, touched = false;
  const values = () => $$('.part', parts).map((p) => ({ method: $('input:checked', p).value, amount_cents: cents($('.amount', p).value) ?? 0 })).filter((p) => p.amount_cents > 0);
  const status = () => {
    let text = '';
    try {
      const left = (cents(f.price.value) ?? 0) - a.paid_cents - values().reduce((s, p) => s + p.amount_cents, 0);
      text = left > 0 ? `Fica em aberto: ${fmt.money(left)}` : left < 0 ? `Passou ${fmt.money(-left)} do valor final` : 'Tudo recebido';
    } catch (e) { text = e.message; }
    $('.total', d).textContent = text;
  };
  const add = (amount) => {
    const p = document.createElement('div');
    p.className = 'part';
    render(p, html`${methods(`m${n++}`)}<label>Valor recebido agora (R$) <input class="amount" inputmode="decimal" value="${reais(amount)}"></label>`);
    parts.append(p);
  };
  add(a.price_cents == null ? null : a.price_cents - a.paid_cents);
  // Enquanto ninguém mexe no recebimento, ele acompanha o valor final.
  form.addEventListener('input', (e) => {
    if (e.target.matches('.amount')) touched = true;
    if (e.target === f.price && !touched) try { $('.amount', parts).value = reais(Math.max(0, (cents(f.price.value) ?? 0) - a.paid_cents)); } catch { /* ainda digitando */ }
    status();
  });
  $('#split', d).onclick = () => { touched = true; add(null); $$('.amount', parts).at(-1).focus(); };
  status();
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button.primary', form), async () => {
      const r = await admin(`/appointments/${a.id}/finish`, 'POST', { price_cents: cents(f.price.value), record: f.record.value, payments: values() });
      await hooks.refresh();
      finished(r);
    });
  });
}

function finished({ appointment: a, next }) {
  const names = next?.services.map((id) => S.services.find((s) => s.id === id)?.name).filter(Boolean).join(' + ');
  const d = dialog(html`<h2>Atendimento concluído</h2>
    ${next ? html`<p>Próxima visita sugerida, na época do retorno:</p><p class="summary"><strong>${names}</strong><br>${when(next.start)}</p>
      <button class="primary" id="book">Marcar a próxima visita</button>
      ${link(a.phone, `${hello(a)} Agradeço a sua visita de hoje! Para manter o resultado, sugiro ${names} em ${when(next.start)}. Posso reservar para você?`, 'Convidar pelo WhatsApp')}`
    : link(a.phone, `${hello(a)} Agradeço a sua visita de hoje! Qualquer dúvida sobre os cuidados em casa, é só chamar.`, 'Agradecer pelo WhatsApp', 'primary')}`);
  $('#book', d)?.addEventListener('click', () => apptDialog({ name: a.name, phone: a.phone, services: next.services, size: a.size, date: next.start.slice(0, 10), time: fmt.time(next.start) }));
}

function receive(a, due) {
  const d = dialog(html`<h2>Receber de ${firstName(a.name)}</h2><form>${methods()}<label>Valor (R$) <input name="amount" inputmode="decimal" required value="${reais(due)}"></label><button class="primary">Registrar</button></form>`);
  $('form', d).addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target.elements;
    busy($('.primary', d), async () => {
      await admin(`/appointments/${a.id}/payments`, 'POST', { method: f.method.value, amount_cents: cents(f.amount.value) ?? 0 });
      d.close(); toast('Pagamento registrado.'); await hooks.refresh();
    });
  });
}

// Vaga aberta: mostra primeiro quem pediu justamente aquele dia ou período.
async function offerSlot(a) {
  if (a.start <= `${S.today}T00:00`) return;
  const { waitlist } = await admin('/radar');
  const list = waitlist.map((w) => { const p = parseWhen(w.preference, w.created.slice(0, 10)); return { ...w, fit: !!understood(p) && matches(p, a.start) }; })
    .sort((x, y) => y.fit - x.fit).slice(0, 6);
  if (!list.length) { toast('Atendimento cancelado.'); return; }
  dialog(html`<h2>Vaga aberta</h2><p>${when(a.start)}. Quem está esperando:</p><ul class="rows">${list.map((w) => html`<li><div><b>${w.name}</b>
    <span>${w.fit ? 'Combina com o pedido: ' : ''}${w.preference || w.service}</span></div>${link(w.phone, `${hello(w)} Abriu uma vaga ${when(a.start)}. Quer ficar com ela?`, 'Chamar', w.fit ? 'primary' : 'secondary')}</li>`)}</ul>`);
}

// ---------- caixa ----------
const PERIODS = { day: 'Dia', week: 'Semana', month: 'Mês' };
export async function caixaView(view) {
  S.period ??= 'day'; S.cash ??= S.today;
  const p = S.period, d = S.cash;
  const monday = plusDays(d, -((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7));
  const first = `${d.slice(0, 8)}01`, last = plusDays(`${plusDays(first, 31).slice(0, 8)}01`, -1);
  const [from, to] = p === 'day' ? [d, d] : p === 'week' ? [monday, plusDays(monday, 6)] : [first, last];
  const c = await admin(`/caixa?from=${from}&to=${to}`);
  if (S.tab !== 'caixa') return;
  S.open = c.open;
  const title = p === 'day' ? (d === S.today ? 'Hoje' : fmt.long(d)) : p === 'week' ? `${fmt.short(from)} a ${fmt.short(to)}` : `${fmt.monthLong(d)} de ${d.slice(0, 4)}`;
  const left = c.received - c.fees - c.cost, top = Math.max(1, ...c.services.map((s) => s.total ?? 0));
  render(view, html`<h1>Caixa</h1>
    <div class="agenda-head"><div class="chips" role="radiogroup" aria-label="Período">${Object.entries(PERIODS).map(([id, label]) => html`<label class="chip"><input type="radio" name="period" value="${id}" ${id === p && 'checked'}><span>${label}</span></label>`)}</div>
      <div><button class="secondary" data-cash="-1" aria-label="Período anterior">←</button><button class="secondary" data-cash="1" aria-label="Próximo período">→</button></div></div>
    <section class="cash"><h2>${title}</h2><p class="big">${fmt.money(c.received)}</p><p class="hint">recebidos em ${c.visits} ${c.visits === 1 ? 'atendimento concluído' : 'atendimentos concluídos'}</p>
      <dl><div><dt>Taxas e impostos</dt><dd>${fmt.money(c.fees)}</dd></div><div><dt>Material usado</dt><dd>${fmt.money(c.cost)}</dd></div>
        <div><dt>Sobra antes das despesas fixas</dt><dd><b>${fmt.money(left)}</b></dd></div>${c.expected > 0 && html`<div><dt>Ainda marcado neste período</dt><dd>${fmt.money(c.expected)}</dd></div>`}</dl></section>
    ${c.methods.length > 0 && html`<section><h2>Formas de pagamento</h2><ul class="rows">${c.methods.map((m) => html`<li><div>${METHODS[m.method]}</div><b>${fmt.money(m.total)}</b></li>`)}</ul></section>`}
    ${c.services.length > 0 && html`<section><h2>O que mais rendeu</h2><ul class="rows bars">${c.services.map((s) => html`<li style="--w:${((s.total ?? 0) / top) * 100}%"><div><b>${s.name}</b><span>${s.n} ${s.n === 1 ? 'vez' : 'vezes'}</span></div><b>${fmt.money(s.total ?? 0)}</b></li>`)}</ul></section>`}
    <section><h2>A receber</h2>${c.open.length ? html`<ul class="rows">${c.open.map((a) => html`<li><button class="row-main" data-owes="${a.id}"><b>${a.name}: ${fmt.money(a.price_cents - a.paid_cents)}</b><span>${a.service}, ${fmt.short(a.start)}</span></button></li>`)}</ul>`
      : html`<p class="empty">Ninguém devendo.</p>`}</section>`);
  $$('[name=period]', view).forEach((r) => { r.onchange = () => { S.period = r.value; busy(null, () => caixaView(view)); }; });
  $$('[data-cash]', view).forEach((b) => { b.onclick = () => {
    const step = +b.dataset.cash;
    S.cash = p === 'day' ? plusDays(d, step) : p === 'week' ? plusDays(d, 7 * step) : step > 0 ? plusDays(last, 1) : plusDays(first, -1);
    busy(b, () => caixaView(view));
  }; });
  $$('[data-owes]', view).forEach((b) => { b.onclick = () => openAppt(S.open.find((a) => a.id === +b.dataset.owes)); });
}

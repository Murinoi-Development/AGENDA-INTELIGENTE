// Catálogo de procedimentos e formação de preço.
import { $, $$, html, render, fmt, toast, busy } from './ui.js';
import { METHODS, suggest, marginOf, hourCost } from './pricing.js';
import { S, admin, dialog, cents, reais, hooks } from './painel.js';

const num = (v) => { const n = +String(v).replace(',', '.'); if (!Number.isFinite(n)) throw new Error('Confira os números.'); return n; };
const ready = (p) => hourCost(p) > 0;

export async function servicosView(view) {
  const [services, p] = await Promise.all([admin('/services'), admin('/pricing')]);
  if (S.tab !== 'servicos') return;
  Object.assign(S, { services, pricing: p, sizes: p.sizes });
  const groups = new Map();
  for (const s of services) { const g = !s.active ? 'Fora do agendamento' : s.category || 'Geral'; groups.set(g, [...(groups.get(g) ?? []), s]); }
  const tag = (s) => {
    if (!ready(p) || !(s.price_cents > 0)) return '';
    const m = marginOf(s.price_cents, s, p);
    return html`<span class="tag ${m < 0 ? 'low' : m < p.margin ? 'mid' : 'ok'}">${m < 0 ? 'Abaixo do custo' : `Margem ${m}%`}</span>`;
  };
  render(view, html`<h1>Procedimentos e preços</h1>
    ${!ready(p) && html`<p class="summary">Preencha <a href="#custos">Custos e margem</a> para ver o preço sugerido e a margem de cada procedimento.</p>`}
    ${[...groups].map(([name, list]) => html`<section><h2>${name}</h2><ul class="rows">${list.map((s) => html`<li><button class="row-main split" data-svc="${s.id}"><b>${s.name}</b><b>${s.price_cents == null ? 'A combinar' : `${s.sized ? 'desde ' : ''}${fmt.money(s.price_cents)}`}</b>
      <span>${fmt.duration(s.duration)}${s.real && Math.abs(s.real - s.duration) >= 10 && ` · na prática, ${fmt.duration(s.real)}`}${s.return_days > 0 && ` · volta em ${s.return_days} dias`}</span>${tag(s)}</button></li>`)}</ul></section>`)}
    <button class="primary fit" data-svc="0">Novo procedimento</button>
    <form id="adjust" class="copy"><label>Reajustar todos os preços (%) <input type="number" name="pct" min="-50" max="100" step="1" required placeholder="10"></label><button class="secondary">Aplicar</button></form>
    <form id="custos"><section><h2>Custos e margem</h2>
      <p class="hint">A conta usa o tempo de cada procedimento, o material e estes valores. As clientes não veem nada disso.</p>
      <div class="pair"><label>Despesas por mês (R$) <small>aluguel, luz, internet, produtos de uso geral</small><input name="monthly" inputmode="decimal" value="${p.monthly_cents ? reais(p.monthly_cents) : ''}"></label>
        <label>Quanto você quer receber por mês (R$) <small>seu salário, separado do lucro</small><input name="income" inputmode="decimal" value="${p.income_cents ? reais(p.income_cents) : ''}"></label></div>
      <div class="pair"><label>Horas atendendo por mês <input type="number" name="hours" min="0" max="744" value="${p.hours || ''}"></label>
        <label>Margem de lucro (%) <input name="margin" inputmode="decimal" value="${p.margin}"></label><label>Imposto (%) <input name="tax" inputmode="decimal" value="${p.tax}"></label></div>
      <div class="pair">${Object.entries(METHODS).map(([id, label]) => html`<label>Taxa ${label} (%) <input name="fee_${id}" inputmode="decimal" value="${p.fees[id]}"></label>`)}</div>
      ${ready(p) && html`<p class="total">Sua hora custa ${fmt.money(Math.round(hourCost(p)))}</p>`}</section>
      <section><h2>Comprimento do cabelo</h2><p class="hint">Vale para os procedimentos marcados como “varia com o comprimento”. Apague o nome para tirar uma opção.</p>
        <div class="sizes"><span>Nome</span><span>Preço +%</span><span>Tempo +min</span>${Array.from({ length: Math.min(6, p.sizes.length + 1) }, (_, i) => p.sizes[i] ?? { name: '', pct: 0, minutes: 0 }).map((s) => html`
          <input name="s_name" maxlength="30" aria-label="Nome" value="${s.name}"><input name="s_pct" type="number" min="0" max="300" aria-label="Acréscimo no preço em %" value="${s.pct}"><input name="s_min" type="number" min="0" max="240" aria-label="Minutos a mais" value="${s.minutes}">`)}</div></section>
      <button class="primary fit">Salvar custos</button></form>`);
  $$('[data-svc]', view).forEach((b) => { b.onclick = () => serviceDialog(services.find((s) => s.id === +b.dataset.svc)); });
  $('#adjust').addEventListener('submit', (e) => {
    e.preventDefault();
    const pct = +e.target.elements.pct.value;
    if (!confirm(`Reajustar em ${pct}% todos os procedimentos com preço? Horários já marcados não mudam.`)) return;
    busy($('button', e.target), async () => { const { changed } = await admin('/services/adjust', 'POST', { pct }); toast(`${changed} ${changed === 1 ? 'preço reajustado' : 'preços reajustados'}.`); await hooks.tab('servicos'); });
  });
  $('#custos').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target.elements, all = (n) => $$(`[name=${n}]`, e.target).map((i) => i.value);
    busy($('button', e.target), async () => {
      const [names, pcts, mins] = ['s_name', 's_pct', 's_min'].map(all);
      await admin('/pricing', 'PUT', { monthly_cents: cents(f.monthly.value) ?? 0, income_cents: cents(f.income.value) ?? 0, hours: +f.hours.value, margin: num(f.margin.value), tax: num(f.tax.value),
        fees: Object.fromEntries(Object.keys(METHODS).map((m) => [m, num(f[`fee_${m}`].value)])),
        sizes: names.map((name, i) => ({ name: name.trim(), pct: +pcts[i], minutes: +mins[i] })).filter((s) => s.name) });
      toast('Custos salvos.'); await hooks.tab('servicos');
    });
  });
}

function serviceDialog(s) {
  const p = S.pricing, categories = [...new Set(S.services.map((x) => x.category).filter(Boolean))];
  const d = dialog(html`<h2>${s ? 'Editar procedimento' : 'Novo procedimento'}</h2><form>
    <label>Nome <input name="name" required maxlength="80" value="${s?.name}"></label>
    <label>Categoria <input name="category" maxlength="40" list="cats" placeholder="Corte, Cor, Tratamento" value="${s?.category}"></label><datalist id="cats">${categories.map((c) => html`<option value="${c}">`)}</datalist>
    <label>Descrição <textarea name="description" rows="2" maxlength="300">${s?.description}</textarea></label>
    <div class="pair"><label>Duração (min) <input type="number" name="duration" required min="5" max="600" value="${s?.duration ?? 60}"></label>
      <label>Material usado (R$) <input name="cost" inputmode="decimal" placeholder="0,00" value="${s?.cost_cents ? reais(s.cost_cents) : ''}"></label>
      <label>Preço (R$) <input name="price" inputmode="decimal" placeholder="A combinar" value="${reais(s?.price_cents)}"></label></div>
    ${s?.real && html`<p class="hint">Nos últimos atendimentos cronometrados, levou ${fmt.duration(s.real)} em média.</p>`}
    <div class="advice" role="status"></div>
    <label class="check"><input type="checkbox" name="sized" ${s?.sized && 'checked'}><span>Preço e tempo variam com o comprimento do cabelo</span></label>
    <label>Convidar para voltar após (dias) <input type="number" name="return_days" min="0" max="730" value="${s?.return_days ?? 0}"></label>
    <label class="check"><input type="checkbox" name="active" ${(!s || s.active) && 'checked'}><span>Aparece no agendamento</span></label><button class="primary">Salvar procedimento</button></form>`);
  const form = $('form', d), f = form.elements;
  const advice = () => {
    let content = '';
    try {
      const work = { duration: +f.duration.value, cost_cents: cents(f.cost.value) ?? 0 }, value = cents(f.price.value);
      if (!ready(p)) content = html`<p class="hint">Preencha Custos e margem para ver o preço sugerido.</p>`;
      else if (work.duration > 0) {
        const { min, ideal } = suggest(work, p);
        content = html`<p>Sugerido: <b>${fmt.money(ideal)}</b>. Abaixo de ${fmt.money(min)} você perde dinheiro.${value > 0 && ` Com ${fmt.money(value)}, a margem é de ${marginOf(value, work, p)}%.`}</p>
          ${value !== ideal && html`<button type="button" class="link">Usar o preço sugerido</button>`}`;
      }
    } catch { /* ainda digitando */ }
    render($('.advice', d), content);
    $('.advice button', d)?.addEventListener('click', () => { f.price.value = reais(suggest({ duration: +f.duration.value, cost_cents: cents(f.cost.value) ?? 0 }, p).ideal); advice(); });
  };
  form.addEventListener('input', advice);
  advice();
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy($('button.primary', form), async () => {
      await admin(`/services${s ? `/${s.id}` : ''}`, s ? 'PATCH' : 'POST', { name: f.name.value, category: f.category.value, description: f.description.value, duration: +f.duration.value,
        cost_cents: cents(f.cost.value) ?? 0, price_cents: cents(f.price.value), sized: f.sized.checked, return_days: +f.return_days.value, active: f.active.checked });
      d.close(); toast('Procedimento salvo.'); await hooks.tab('servicos');
    });
  });
}

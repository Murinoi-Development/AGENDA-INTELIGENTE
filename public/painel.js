// Peças comuns às telas do painel.
import { $, html, render, api, store, fmt } from './ui.js';
import { quote } from './pricing.js';
import { norm } from './parse.js';

export const S = { tab: 'agenda', date: null, today: null, info: null, services: [], sizes: [], agenda: null, lastId: null, search: '' };
export const STATUS = { scheduled: 'A confirmar', confirmed: 'Confirmado', done: 'Realizado', no_show: 'Faltou', cancelled: 'Cancelado' };
export const hooks = {}; // login, refresh e tab, definidos em admin.js

export async function admin(path, method, body) {
  try { return await api(`/admin${path}`, { method, body }); } catch (e) {
    if (e.status === 401) { store.del('session'); $('dialog')?.remove(); hooks.login(); }
    throw e;
  }
}

export function dialog(content) {
  $('dialog')?.remove();
  const d = document.createElement('dialog');
  render(d, html`<button class="close" aria-label="Fechar">×</button>${content}`);
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  $('.close', d).onclick = () => d.close();
  // Só fecha se o toque começou e terminou fora: arrastar para selecionar texto não perde o que foi escrito.
  let outside = false;
  d.addEventListener('pointerdown', (e) => { outside = e.target === d; });
  d.addEventListener('click', (e) => { if (e.target === d && outside) d.close(); });
  d.showModal();
  return d;
}

/** "1.250,50" vira 125050; vazio vira null. */
export function cents(value) {
  const v = String(value).trim().replace(/[R$\s]/g, '');
  if (!v) return null;
  const n = +(v.includes(',') ? v.replace(/\./g, '').replace(',', '.') : v);
  if (!Number.isFinite(n) || n < 0) throw new Error('Confira o valor, por exemplo 150,00.');
  return Math.round(n * 100);
}
export const reais = (c) => (c == null ? '' : (c / 100).toFixed(2).replace('.', ','));
export const price = (c) => (c == null ? 'a combinar' : fmt.money(c));

/** Campo de procedimentos com busca, comprimento e total. Devolve a escolha por `read()`. */
export function servicePicker(root, { chosen = [], size = '', onChange = () => {} }) {
  const list = S.services.filter((s) => s.active || chosen.includes(s.id));
  render(root, html`<fieldset class="picker"><legend>Procedimentos</legend>
    ${list.length > 8 && html`<input type="search" placeholder="Buscar procedimento" aria-label="Buscar procedimento">`}
    <div class="chips">${list.map((s) => html`<label class="chip"><input type="checkbox" value="${s.id}" ${chosen.includes(s.id) && 'checked'}><span>${s.name}</span></label>`)}</div></fieldset>
    <label class="size" hidden>Comprimento do cabelo <select name="size">${S.sizes.map((x) => html`<option ${x.name === size && 'selected'}>${x.name}</option>`)}</select></label>`);
  // A ordem em que se toca é a ordem do atendimento.
  const picked = chosen.filter((id) => list.some((s) => s.id === id));
  const services = () => picked.map((id) => list.find((s) => s.id === id));
  const read = () => {
    const sized = S.sizes.length > 0 && services().some((s) => s.sized);
    const chosenSize = sized ? S.sizes.find((x) => x.name === $('select', root).value) : undefined;
    return { services: [...picked], size: chosenSize?.name ?? '', ...(({ duration, price_cents }) => ({ duration, price_cents }))(quote(services(), chosenSize)) };
  };
  const update = () => { $('.size', root).hidden = !(S.sizes.length && services().some((s) => s.sized)); onChange(read()); };
  root.addEventListener('change', (e) => {
    if (e.target.type === 'checkbox') {
      const id = +e.target.value;
      if (e.target.checked) picked.push(id); else picked.splice(picked.indexOf(id), 1);
    }
    if (e.target.type !== 'search') update();
  });
  $('[type=search]', root)?.addEventListener('input', (e) => {
    for (const c of root.querySelectorAll('.chip')) c.hidden = !norm(c.textContent).includes(norm(e.target.value)) && !$('input', c).checked;
  });
  update();
  return { read };
}

/** Período pronto para mostrar os próximos horários livres. */
export async function freeSlots({ services, size }, from, ignore = 0) {
  const q = new URLSearchParams({ services: services.join(','), size, from, ignore });
  return (await admin(`/slots?${q}`)).days.filter((d) => d.slots.length);
}

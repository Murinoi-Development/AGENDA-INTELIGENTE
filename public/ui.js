import { API_BASE } from './config.js';
import { norm } from './parse.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// Template seguro: todo valor é escapado, exceto o que já veio de html`` ou raw().
class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Safe(s);
const out = (v) => Array.isArray(v) ? v.map(out).join('') : v instanceof Safe ? v.s
  : v == null || v === false ? '' : String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const html = (parts, ...v) => new Safe(parts.reduce((s, p, i) => s + out(v[i - 1]) + p));
export const render = (el, content) => { el.innerHTML = out(content); };

const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
export const store = { get: read, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* modo privado */ } }, del: (k) => { try { localStorage.removeItem(k); } catch { /* idem */ } } };

export const inApp = !!API_BASE;
// Endereço da agenda, na raiz do domínio ou dentro de um caminho como /agenda.
const ROOT = API_BASE || new URL('.', import.meta.url).href.replace(/\/$/, '');
export const siteUrl = (path) => ROOT + path;

export async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (inApp && store.get('session')) headers.Authorization = `Bearer ${store.get('session')}`;
  let res;
  try {
    res = await fetch(`${ROOT}/api${path}`, { method, headers, body: body && JSON.stringify(body) });
  } catch { throw Object.assign(new Error('Sem conexão. Verifique a internet e tente de novo.'), { status: 0 }); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Algo deu errado. Tente de novo.'), { status: res.status });
  return data;
}

const at = (date) => new Date(`${date.slice(0, 10)}T12:00:00Z`);
const f = (o) => { const x = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', ...o }); return (d) => x.format(at(d)).replace(/\./g, ''); };
export const fmt = {
  weekday: f({ weekday: 'short' }), day: f({ day: 'numeric' }), month: f({ month: 'short' }), monthLong: f({ month: 'long' }),
  long: f({ weekday: 'long', day: 'numeric', month: 'long' }), short: f({ day: '2-digit', month: '2-digit' }),
  full: f({ day: '2-digit', month: '2-digit', year: 'numeric' }), time: (s) => s.slice(11, 16),
  money: (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }),
  phone: (d) => d.replace(/^(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3'),
  duration: (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`),
};
export const firstName = (n) => n.trim().split(/\s+/)[0];
export const whatsapp = (phone, message) => `https://wa.me/55${phone}?text=${encodeURIComponent(message)}`;
export const same = (a, b) => norm(a).includes(norm(b));

export function maskPhone(input) {
  input.addEventListener('input', () => {
    if (input.selectionStart !== input.value.length) return;
    let d = input.value.replace(/\D/g, '');
    if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
    d = d.slice(0, 11);
    const cut = d.length > 10 ? 7 : 6;
    input.value = d.length <= 2 ? d : `(${d.slice(0, 2)}) ${d.slice(2, cut)}${d.length > cut ? `-${d.slice(cut)}` : ''}`;
  });
}

let timer;
export function toast(message, bad = false) {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast${bad ? ' bad' : ''}`;
  // Popover sobe para a camada do topo, acima de qualquer janela aberta.
  if (el.matches(':popover-open')) el.hidePopover();
  el.showPopover?.();
  clearTimeout(timer);
  timer = setTimeout(() => el.hidePopover?.(), 4500);
}

/** Executa a ação do botão uma vez por vez e mostra o erro, se houver. */
export async function busy(button, fn) {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try { return await fn(); } catch (e) { toast(e.message, true); } finally { if (button) button.disabled = false; }
}

export function registerWorker() {
  if (!inApp && 'serviceWorker' in navigator) navigator.serviceWorker.register(siteUrl('/sw.js')).catch(() => {});
}

// Espelho de IA: foto, escolha do visual e comparação antes/depois.
import { $, html, render, api, toast, busy, inApp } from './ui.js';

let photo = null;   // só na memória desta tela
let job = null;
let choice = {};
let run = 0;        // invalida respostas de telas anteriores

const src = (b64) => `data:image/jpeg;base64,${b64}`;
const discard = () => { if (job) api(`/mirror/${job}`, { method: 'DELETE' }).catch(() => {}); job = null; };
export function leaveMirror() { run++; discard(); photo = null; choice = {}; }

/** Reduz no próprio aparelho; redesenhar também remove localização e outros metadados. */
async function shrink(file) {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('Não foi possível abrir essa foto. Tente outra.'); });
  const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
  const w = Math.floor(bitmap.width * scale / 16) * 16, h = Math.floor(bitmap.height * scale / 16) * 16;
  if (Math.min(w, h) < 384) throw new Error('A foto é pequena demais. Use uma com mais qualidade.');
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = canvas.getContext('2d');
  const k = Math.max(w / bitmap.width, h / bitmap.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, (w - bitmap.width * k) / 2, (h - bitmap.height * k) / 2, bitmap.width * k, bitmap.height * k);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.93).split(',')[1];
}

export function mirrorView(view, groups, { back, onBook }) {
  const mine = ++run;
  const active = () => mine === run;

  function start() {
    render(view, html`${back}<h1>Veja no espelho antes</h1>
      <p>Rosto de frente, luz natural e cabelo inteiro na foto dão o melhor resultado.</p>
      <div class="stack">
        <label class="primary filebtn">Tirar foto<input type="file" accept="image/*" capture="user"></label>
        <label class="secondary filebtn">Escolher da galeria<input type="file" accept="image/*"></label></div>`);
    view.querySelectorAll('input').forEach((i) => i.addEventListener('change', () => i.files[0] && busy(i, async () => {
      const next = await shrink(i.files[0]);
      if (active()) { photo = next; pick(); }
    })));
  }

  function pick() {
    render(view, html`${back}<h1>O que você quer mudar?</h1>
      <figure class="shot"><img src="${src(photo)}" alt="Sua foto"></figure>
      <form id="look">${groups.map((g) => html`<fieldset><legend>${g.label}</legend><div class="chips">
        ${[{ id: '', label: 'Manter' }, ...g.items].map((i) => html`<label><input type="radio" name="${g.id}" value="${i.id}" ${(choice[g.id] ?? '') === i.id && 'checked'}><span>${i.label}</span></label>`)}</div></fieldset>`)}
        <label class="check"><input type="checkbox" name="consent" required><span>A foto é minha, tenho 18 anos ou mais e autorizo o uso dela só para esta simulação. Ela é apagada em até 15 minutos.</span></label>
        <button class="primary">Simular</button></form>
      <button class="link" id="again">Usar outra foto</button>`);
    $('#again').onclick = () => { photo = null; start(); };
    $('#look').addEventListener('submit', (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.target));
      choice = Object.fromEntries(groups.map((g) => [g.id, data[g.id]]).filter(([, v]) => v));
      if (!Object.keys(choice).length) { toast('Escolha ao menos uma mudança.', true); return; }
      busy($('button.primary', e.target), async () => {
        discard();
        const { id } = await api('/mirror', { method: 'POST', body: { photo, look: choice, consent: true } });
        if (!active()) { api(`/mirror/${id}`, { method: 'DELETE' }).catch(() => {}); return; }
        job = id;
        await wait(id);
      });
    });
  }

  async function wait(id) {
    render(view, html`<h1>Preparando seu visual</h1><figure class="shot working"><img src="${src(photo)}" alt=""></figure><p id="state" role="status">Só um instante.</p>`);
    for (let failures = 0; active();) {
      await new Promise((r) => setTimeout(r, 1200));
      if (!active()) return;
      let r;
      try { r = await api(`/mirror/${id}`); failures = 0; } catch (e) {
        if (e.status === 0 && ++failures < 5) continue;
        r = { status: 'failed', error: e.message };
      }
      if (!active()) return;
      if (r.status === 'done') { compare(r); return; }
      if (r.status === 'failed') { discard(); pick(); toast(r.error, true); return; }
      $('#state').textContent = r.warming ? 'Ligando o espelho. A primeira simulação pode levar alguns minutos.' : r.ahead ? `Há ${r.ahead} na sua frente.` : 'Só um instante.';
    }
  }

  function compare(r) {
    render(view, html`<h1>Que tal assim?</h1>
      <figure class="shot compare" style="--cut:50%"><img src="${src(photo)}" alt="Antes"><img class="after" src="${src(r.image)}" alt="Simulação: ${r.label}"><figcaption>${r.label}</figcaption></figure>
      <input class="slider" type="range" min="0" max="100" value="50" aria-label="Comparar antes e depois">
      <p class="hint">Simulação feita por IA. O resultado real depende do seu fio, do histórico de química e da avaliação profissional.</p>
      <div class="stack"><button class="primary" id="book">Agendar com esse visual</button><button class="secondary" id="other">Testar outro visual</button>
        ${!inApp && html`<a class="secondary" download="meu-visual.jpg" href="${src(r.image)}">Salvar imagem</a>`}
        <button class="link danger" id="erase">Apagar foto e simulação</button></div>`);
    $('.slider', view).addEventListener('input', (e) => $('.shot', view).style.setProperty('--cut', `${e.target.value}%`));
    $('#book').onclick = () => onBook(r.label);
    $('#other').onclick = pick;
    $('#erase').onclick = () => { discard(); photo = null; choice = {}; start(); toast('Foto e simulação apagadas.'); };
  }
  start();
}

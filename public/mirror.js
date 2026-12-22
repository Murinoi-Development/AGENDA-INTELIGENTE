// Espelho de IA: a cliente mostra o exemplo, envia a foto de hoje e vê o resultado nela.
import { $, html, render, api, toast, busy, inApp } from './ui.js';

const photos = { example: null, current: null }; // só na memória desta tela
let job = null;
let run = 0; // invalida respostas de telas anteriores

const src = (b64) => `data:image/jpeg;base64,${b64}`;
const discard = () => { if (job) api(`/mirror/${job}`, { method: 'DELETE' }).catch(() => {}); job = null; };
const forget = () => { discard(); photos.example = photos.current = null; };
export function leaveMirror() { run++; forget(); }

/** Reduz no próprio aparelho; redesenhar também remove localização e outros metadados. */
async function shrink(file) {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('Não foi possível abrir essa foto. Tente outra.'); });
  const scale = Math.min(1, 1536 / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale), h = Math.round(bitmap.height * scale);
  if (Math.min(w, h) < 360) { bitmap.close(); throw new Error('A foto é pequena demais. Use uma com mais qualidade.'); }
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.93).split(',')[1];
}

const SLOTS = [
  { id: 'example', title: 'Cabelo desejado', empty: 'Escolher foto de exemplo', alt: 'Foto de exemplo' },
  { id: 'current', title: 'Seu cabelo hoje', empty: 'Tirar foto agora', alt: 'Sua foto de hoje', camera: true },
];

export function mirrorView(view, { back, onBook }) {
  const mine = ++run;
  const active = () => mine === run;

  function setup() {
    render(view, html`${back}<h1>Veja o cabelo dos sonhos em você</h1>
      <div class="duo">${SLOTS.map((s) => html`<div class="slot"><h2>${s.title}</h2>
        <label class="frame ${photos[s.id] && 'full'}">${photos[s.id] ? html`<img src="${src(photos[s.id])}" alt="${s.alt}">` : s.empty}
          <input type="file" accept="image/*" ${s.camera && 'capture="user"'} data-photo="${s.id}" aria-label="${photos[s.id] ? `Trocar: ${s.title}` : s.empty}"></label>
        ${s.camera && html`<label class="link filebtn">Usar foto da galeria<input type="file" accept="image/*" data-photo="${s.id}"></label>`}</div>`)}</div>
      <p class="hint">Na sua foto: rosto de frente, luz natural e o cabelo inteiro aparecendo. No exemplo: cabelo de perto, de preferência no mesmo ângulo.</p>
      <form id="look">
        <label class="check"><input type="checkbox" name="consent" required><span>A foto de hoje é minha, tenho 18 anos ou mais e autorizo o uso das duas fotos só para esta simulação. Elas são apagadas em até 15 minutos.</span></label>
        <button class="primary" ${!(photos.example && photos.current) && 'disabled'}>Ver em mim</button></form>`);
    view.querySelectorAll('[data-photo]').forEach((i) => i.addEventListener('change', async () => {
      if (!i.files[0]) return;
      try {
        const next = await shrink(i.files[0]);
        if (!active()) return;
        photos[i.dataset.photo] = next;
        const agreed = $('[name=consent]', view).checked;
        setup();
        $('[name=consent]', view).checked = agreed;
      } catch (e) { toast(e.message, true); }
    }));
    $('#look').addEventListener('submit', (e) => {
      e.preventDefault();
      busy($('button.primary', e.target), async () => {
        discard();
        const { id } = await api('/mirror', { method: 'POST', body: { ...photos, consent: true } });
        if (!active()) { api(`/mirror/${id}`, { method: 'DELETE' }).catch(() => {}); return; }
        job = id;
        await wait(id);
      });
    });
  }

  async function wait(id) {
    render(view, html`<h1>Criando seu novo cabelo</h1><figure class="shot working"><img src="${src(photos.current)}" alt=""></figure><p id="state" role="status">Só um instante.</p>`);
    for (let failures = 0; active();) {
      await new Promise((r) => setTimeout(r, 1500));
      if (!active()) return;
      let r;
      try { r = await api(`/mirror/${id}`); failures = 0; } catch (e) {
        if (e.status === 0 && ++failures < 5) continue;
        r = { status: 'failed', error: e.message };
      }
      if (!active()) return;
      if (r.status === 'done') { compare(r); return; }
      if (r.status === 'failed') { discard(); setup(); toast(r.error, true); return; }
      const text = r.status === 'running' ? 'Criando várias versões para escolher a mais parecida com o seu exemplo. Leva alguns minutos.'
        : r.warming ? 'Ligando o espelho. A primeira simulação pode levar alguns minutos.'
          : r.ahead ? `Há ${r.ahead} na sua frente.` : 'Só um instante.';
      if ($('#state').textContent !== text) $('#state').textContent = text;
    }
  }

  function compare(r) {
    render(view, html`<h1>Olha você!</h1>
      <figure class="shot compare" style="--cut:50%"><img src="${src(photos.current)}" alt="Seu cabelo hoje"><img class="after" src="${src(r.image)}" alt="Simulação do novo cabelo"><figcaption>Simulação por IA</figcaption></figure>
      <input class="slider" type="range" min="0" max="100" value="50" aria-label="Comparar hoje e simulação">
      <div class="ref"><img class="mini" src="${src(photos.example)}" alt="Foto de exemplo"><p>Seu exemplo. O resultado real depende do seu fio, do histórico de química e da avaliação profissional.</p></div>
      <div class="stack"><button class="primary" id="book">Quero agendar</button><button class="secondary" id="other">Testar outro exemplo</button>
        ${!inApp && html`<a class="secondary" download="meu-novo-cabelo.jpg" href="${src(r.image)}">Salvar imagem</a>`}
        <button class="link danger" id="erase">Apagar as fotos e a simulação</button></div>`);
    $('.slider', view).addEventListener('input', (e) => $('.shot', view).style.setProperty('--cut', `${e.target.value}%`));
    $('#book').onclick = onBook;
    $('#other').onclick = () => { discard(); photos.example = null; setup(); };
    $('#erase').onclick = () => { forget(); setup(); toast('Fotos e simulação apagadas.'); };
  }
  setup();
}

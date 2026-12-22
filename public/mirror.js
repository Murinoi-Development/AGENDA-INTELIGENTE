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
  let versions = [], chosen = 0, edits = 0, wish = '', problem = ''; // opções e ajustes, só na memória desta tela

  /** O motivo da falha fica na tela até a próxima tentativa; um aviso rápido passaria despercebido. */
  const alertBox = () => problem && html`<p class="advice" role="alert">${problem}</p>`;

  function setup() {
    render(view, html`${back}<h1>Veja o cabelo dos sonhos em você</h1>${alertBox()}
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
        photos[i.dataset.photo] = next; problem = '';
        const agreed = $('[name=consent]', view).checked;
        setup();
        $('[name=consent]', view).checked = agreed;
      } catch (e) { toast(e.message, true); }
    }));
    $('#look').addEventListener('submit', (e) => {
      e.preventDefault();
      busy($('button.primary', e.target), () => ask({ ...photos }, {
        title: 'Criando seu novo cabelo', image: photos.current, text: 'Criando várias versões para escolher as mais parecidas com o seu exemplo. Leva alguns minutos.',
        done: (images) => { versions = images.map((image, i) => ({ image, name: `Opção ${i + 1}` })); chosen = 0; wish = ''; compare(); }, failed: setup,
      }));
    });
  }

  /** Envia o pedido e acompanha até o fim. O servidor esquece as fotos assim que a tela recebe o resultado. */
  async function ask(body, { title, image, text, done, failed }) {
    discard();
    const { id } = await api('/mirror', { method: 'POST', body: { ...body, consent: true } });
    if (!active()) { api(`/mirror/${id}`, { method: 'DELETE' }).catch(() => {}); return; }
    job = id; problem = '';
    window.scrollTo(0, 0);
    render(view, html`<h1>${title}</h1><figure class="shot working"><img src="${src(image)}" alt=""></figure><p id="state" role="status">Só um instante.</p>
      ${versions.length > 0 && html`<button class="secondary" id="cancel">Cancelar e voltar</button>`}`);
    $('#cancel')?.addEventListener('click', () => { discard(); problem = ''; failed(); });
    const current = () => active() && job === id;
    for (let failures = 0; current();) {
      await new Promise((r) => setTimeout(r, 1500));
      if (!current()) return;
      let r;
      try { r = await api(`/mirror/${id}`); failures = 0; } catch (e) {
        // Celular bloqueado, troca de rede ou servidor reiniciando: o pedido continua valendo.
        if ((e.status === 0 || e.status >= 500) && (document.hidden || ++failures < 40)) continue;
        r = { status: 'failed', error: e.message };
      }
      if (!current()) return;
      if (r.status === 'done') { discard(); done(r.images); window.scrollTo(0, 0); return; }
      if (r.status === 'failed') { discard(); problem = r.error; failed(); window.scrollTo(0, 0); return; }
      const state = r.status === 'running' ? text
        : r.warming ? 'Ligando o espelho. A primeira simulação pode levar alguns minutos.'
          : r.ahead ? `Há ${r.ahead} na sua frente.` : 'Só um instante.';
      if ($('#state').textContent !== state) $('#state').textContent = state;
    }
  }

  function compare() {
    const { image } = versions[chosen];
    render(view, html`<h1>Olha você!</h1>${alertBox()}
      <figure class="shot compare" style="--new:100%"><img src="${src(photos.current)}" alt="Seu cabelo hoje"><img class="after" src="${src(image)}" alt="Simulação do novo cabelo"><figcaption>Simulação por IA</figcaption></figure>
      <div class="versus"><button type="button" data-show="0" aria-pressed="false">Hoje</button>
        <input class="slider" type="range" min="0" max="100" value="100" aria-label="Quanto do novo cabelo aparece">
        <button type="button" data-show="100" aria-pressed="true">Novo cabelo</button></div>
      ${versions.length > 1 && html`<h2>Escolha a sua preferida</h2><div class="options">${versions.map((v, i) => html`<button type="button" data-version="${i}" aria-pressed="${i === chosen}"><img src="${src(v.image)}" alt=""><span>${v.name}</span></button>`)}</div>`}
      <form id="wish"><label>Quer mudar algo nesse cabelo?<textarea name="request" rows="2" maxlength="300" required placeholder="Ex.: franja mais curta e cor menos laranja">${wish}</textarea></label>
        <button class="secondary">Aplicar mudança</button></form>
      <div class="ref"><img class="mini" src="${src(photos.example)}" alt="Foto de exemplo"><p>Seu exemplo. O resultado real depende do seu fio, do histórico de química e da avaliação profissional.</p></div>
      <div class="stack"><button class="primary" id="book">Quero agendar</button><button class="secondary" id="other">Testar outro exemplo</button>
        ${!inApp && html`<a class="secondary" download="meu-novo-cabelo.jpg" href="${src(image)}">Salvar imagem</a>`}
        <button class="link danger" id="erase">Apagar as fotos e a simulação</button></div>`);
    const slider = $('.slider', view);
    const show = () => {
      $('.shot', view).style.setProperty('--new', `${slider.value}%`);
      view.querySelectorAll('[data-show]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.show === slider.value));
    };
    slider.addEventListener('input', show);
    view.querySelectorAll('[data-show]').forEach((b) => b.addEventListener('click', () => { slider.value = b.dataset.show; show(); }));
    $('#wish').request.addEventListener('input', (e) => { wish = e.target.value; });
    view.querySelectorAll('[data-version]').forEach((b) => b.addEventListener('click', () => {
      chosen = Number(b.dataset.version);
      compare();
      $(`[data-version="${chosen}"]`, view).focus();
    }));
    $('#wish').addEventListener('submit', (e) => {
      e.preventDefault();
      const request = wish.trim();
      busy($('button', e.target), () => ask({ current: photos.current, result: image, request }, {
        title: 'Ajustando seu cabelo', image, text: `Aplicando: ${request}`,
        done: (images) => {
          const first = versions.length;
          edits++;
          versions.push(...images.map((img, i) => ({ image: img, name: `Ajuste ${edits}${images.length > 1 ? 'ab'[i] : ''}` })));
          chosen = first; wish = '';
          compare();
        }, failed: compare,
      }));
    });
    $('#book').onclick = onBook;
    const restart = () => { versions = []; edits = 0; wish = problem = ''; setup(); };
    $('#other').onclick = () => { discard(); photos.example = null; restart(); };
    $('#erase').onclick = () => { forget(); restart(); toast('Fotos e simulação apagadas.'); };
  }
  setup();
}

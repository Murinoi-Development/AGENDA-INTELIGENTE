// Comandos falados ou escritos da profissional. Cada mudança vira um cartão para confirmar.
import { $, $$, html, raw, render, fmt, busy, store, toast, whatsapp, siteUrl, firstName } from './ui.js';
import { norm } from './parse.js';
import { S, admin, dialog, hooks, price } from './painel.js';
import { MIC, canListen, canSpeak, hush, listen, speak } from './voz.js';

let chat = '', log = [], cards = [];
const YES = /^(sim|confirm\w*|pode( confirmar| ser)?|isso( mesmo)?|ok|okay|certo|manda|manda ver|fechado|salva)[\s.!]*$/;
const NO = /^(nao|cancela|descarta\w*|deixa( pra la)?|esquece)[\s.!]*$/;

function message(w) {
  const hello = `Olá, ${firstName(w.name ?? '')}! Aqui é da ${S.info.business.name}.`, link = w.token ? ` Detalhes: ${siteUrl(`/?${w.kind === 'quote' ? 'o' : 'a'}=${w.token}`)}` : '';
  const at = w.start && `${fmt.long(w.start)}, às ${fmt.time(w.start)}`;
  return { text: w.text, booked: `${hello} Seu horário de ${w.service} está marcado para ${at}.${link}`, moved: `${hello} Seu horário de ${w.service} mudou para ${at}.${link}`,
    cancelled: `${hello} Seu horário de ${w.service}, ${at}, foi cancelado. Quando quiser, é só chamar para marcarmos outro.`,
    quote: `${hello} Seu orçamento de ${w.service}: ${price(w.price_cents)}, válido até ${w.valid && fmt.short(w.valid)}. Para ver e escolher o horário: ${siteUrl(`/?o=${w.token}`)}` }[w.kind];
}

export function commandDialog() {
  const d = dialog(html`<h2>Fale com a assistente</h2><div id="cmd-log" class="log" role="log" aria-live="polite"></div><div id="cards"></div>
    ${canListen && html`<button type="button" class="mic" id="mic">${raw(MIC)}<span>Falar</span></button>`}
    <form id="cmd"><label><span class="sr">Comando escrito</span><input name="text" maxlength="1000" autocomplete="off" enterkeyhint="send" placeholder="${canListen ? 'Ou escreva aqui' : 'Escreva ou use o microfone do teclado'}"></label><button class="secondary">Enviar</button></form>
    ${canSpeak && html`<label class="check"><input type="checkbox" id="loud" ${store.get('loud') !== false && 'checked'}><span>Responder em voz alta</span></label>`}`);
  let ear = null;
  d.addEventListener('close', () => { ear?.stop(); hush(); });
  const loud = () => $('#loud', d)?.checked;
  $('#loud', d)?.addEventListener('change', (e) => { store.set('loud', e.target.checked); if (!e.target.checked) hush(); });

  function draw(wait) {
    render($('#cmd-log', d), log.length || wait ? html`${log.slice(-6).map((m) => html`<p class="msg ${m.me && 'mine'}">${m.text}</p>`)}${wait && html`<p class="msg typing" aria-label="Pensando"><i></i><i></i><i></i></p>`}`
      : html`<p class="hint">Experimente dizer:</p><p class="msg">“Marca a Ana Souza sexta às 14h, corte e escova”</p><p class="msg">“Faz um orçamento de coloração, cabelo longo, para a Bia”</p><p class="msg">“Aprenda que aceitamos Pix e cartão em até três vezes”</p><p class="msg">“Responde à Carla que pode trazer a filha”</p>`);
    render($('#cards', d), cards.map((c, i) => html`<article class="card"><h3>${c.title}</h3>${c.lines.map((l) => html`<p>${l}</p>`)}
      ${c.done ? html`<p class="total">${c.done}</p>${c.whatsapp && html`<a class="primary" target="_blank" rel="noopener" href="${whatsapp(c.whatsapp.phone, message(c.whatsapp))}">${c.kind === 'reply' ? 'Enviar no WhatsApp' : 'Avisar no WhatsApp'}</a>`}`
        : html`<div class="actions"><button type="button" class="primary" data-ok="${i}">Confirmar</button><button type="button" class="secondary" data-no="${i}">Descartar</button></div>`}</article>`));
    $$('[data-ok]', d).forEach((b) => { b.onclick = () => busy(b, () => confirmCard(cards[+b.dataset.ok])); });
    $$('[data-no]', d).forEach((b) => { b.onclick = () => { cards.splice(+b.dataset.no, 1); draw(); }; });
    d.scrollTop = d.scrollHeight;
  }
  async function confirmCard(c) {
    Object.assign(c, await admin('/command/run', 'POST', { kind: c.kind, data: c.data }));
    draw();
    S.lastId = null; // foi ela mesma quem marcou: não avisa como novidade
    // Atualiza a tela de trás sem fechar esta janela.
    hooks.refresh().catch(() => {});
  }
  async function send(text) {
    log.push({ me: true, text });
    const open = cards.filter((c) => !c.done), said = norm(text);
    if (open.length && YES.test(said)) {
      draw(true);
      let answer = open.length > 1 ? 'Tudo confirmado.' : 'Feito.';
      for (const c of open) try { await confirmCard(c); } catch (e) { answer = `${c.title}: ${e.message}`; }
      log.push({ text: answer }); draw(); if (loud()) speak(answer);
      return;
    }
    if (open.length && NO.test(said)) { cards = cards.filter((c) => c.done); log.push({ text: 'Descartado.' }); draw(); return; }
    cards = open;
    draw(true);
    try {
      const r = await admin('/command', 'POST', { text, chat });
      chat = r.chat ?? chat;
      cards.push(...r.actions);
      log.push({ text: r.reply || 'Confira abaixo.' });
      if (loud()) speak(r.reply);
    } catch (e) { log.push({ text: e.message }); }
    draw();
  }
  $('#cmd', d).addEventListener('submit', (e) => {
    e.preventDefault();
    const input = e.target.elements.text, text = input.value.trim();
    if (!text) return;
    input.value = '';
    busy($('button', e.target), () => send(text));
  });
  const mic = $('#mic', d);
  mic?.addEventListener('click', async () => {
    if (ear) { ear.stop(); return; }
    hush();
    const label = $('span', mic);
    mic.classList.add('on'); label.textContent = 'Ouvindo… toque para parar';
    try {
      ear = listen((t) => { label.textContent = t; });
      const text = await ear.result;
      if (text && d.open) { label.textContent = 'Um instante'; mic.disabled = true; await send(text); } else if (d.open) toast('Não ouvi nada. Tente de novo mais perto do celular.');
    } catch (e) { toast(e.message, true); }
    ear = null; mic.disabled = false; mic.classList.remove('on'); label.textContent = 'Falar';
  });
  draw();
}
export const micButton = html`<button class="fab" id="command" aria-label="Comando de voz">${raw(MIC)}</button>`;

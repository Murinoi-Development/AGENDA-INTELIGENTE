// Conversa com o atendente virtual. As mensagens ficam só na memória desta tela.
import { MIC, canListen, listen } from './voz.js';
import { $, html, raw, render, api, store, busy, toast, whatsapp } from './ui.js';

let log = [], state = {}, options = [], link = null, booked = null, chat = '';

export function chatView(view, { back, name, ai, tokens, onBooked, onGo, start }) {
  const draw = (typing = false) => {
    render($('#log', view), html`${log.map((m) => html`<p class="msg ${m.me && 'mine'}">${m.text}</p>`)}${typing && html`<p class="msg typing" aria-label="Escrevendo"><i></i><i></i><i></i></p>`}`);
    render($('#options', view), !typing && html`${link && html`<a class="secondary" target="_blank" rel="noopener" href="${link.phone ? whatsapp(link.phone, link.text) : `https://instagram.com/${link.instagram}`}">${link.label}</a>`}
      ${options.map((o) => html`<button class="secondary" type="button" data-value="${o.value}">${o.label}</button>`)}`);
    scrollTo({ top: document.body.scrollHeight, behavior: log.length > 1 ? 'smooth' : 'auto' });
  };
  async function send(text, value = '') {
    if (text) log.push({ me: true, text });
    draw(true);
    try {
      const r = await api('/chat', { method: 'POST', body: { text: value ? '' : text, value, state, chat, tokens: tokens(), me: store.get('me') } });
      if (r.booked) {
        if (state.name) store.set('me', { name: state.name, phone: state.phone });
        booked = r.booked; onBooked(r.booked);
      }
      log.push(...r.messages.map((t) => ({ text: t })));
      ({ state, options } = r);
      link = r.link ?? null; chat = r.chat ?? chat;
    } catch (e) {
      log.push({ text: e.message });
      if (text) options = [{ label: 'Tentar de novo', value: `retry:${value}|${text}` }];
    }
    draw();
  }
  render(view, html`${back}<h1>${name}</h1><div id="log" class="log" role="log" aria-live="polite"></div><div id="options" class="chips"></div>
    <form id="say"><label><span class="sr">Sua mensagem</span><input name="text" maxlength="600" autocomplete="off" enterkeyhint="send" placeholder="Escreva sua mensagem"></label>${canListen && html`<button type="button" class="secondary" id="dictate" aria-label="Falar">${raw(MIC)}</button>`}<button class="primary">Enviar</button></form>
    <p class="hint">Atendimento por ${ai ? 'inteligência artificial' : 'um sistema automático'}. Perguntas sem resposta são anotadas sem o seu contato, para a equipe responder.</p>`);
  $('#say', view).addEventListener('submit', (e) => {
    e.preventDefault();
    const input = e.target.elements.text, text = input.value.trim();
    if (!text) return;
    input.value = '';
    busy($('button.primary', e.target), () => send(text));
  });
  let ear = null;
  $('#dictate', view)?.addEventListener('click', async (e) => {
    const b = e.currentTarget, input = $('#say input', view);
    if (ear) { ear.stop(); return; }
    b.classList.add('on');
    try { ear = listen((t) => { input.value = t; }); input.value = (await ear.result) || input.value; input.focus(); } catch (err) { toast(err.message, true); }
    ear = null; b.classList.remove('on');
  });
  let sending = false;
  $('#options', view).addEventListener('click', async (e) => {
    const b = e.target.closest('[data-value]');
    if (!b || sending) return;
    const { value } = b.dataset, label = b.textContent;
    if (value.startsWith('go:')) { onGo(value.slice(3), { booked, services: state.services ?? [], size: state.size ?? '' }); return; }
    sending = true;
    if (value.startsWith('retry:')) { const [v, ...t] = value.slice(6).split('|'); log.splice(-2); await send(t.join('|'), v); } else await send(label, value);
    sending = false;
    if (matchMedia('(pointer: fine)').matches) $('#say input', view)?.focus();
  });
  if (start) send(start); else if (!log.length) send(''); else draw();
}

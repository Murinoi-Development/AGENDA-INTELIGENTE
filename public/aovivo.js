// Conversa por voz em tempo real com a assistente. O som vai direto para a OpenAI; as ações passam pelo nosso servidor.
import { admin } from './painel.js';

const IDLE = 45_000; // silêncio até desligar sozinha, para não gastar à toa
export const canLive = 'RTCPeerConnection' in window && !!navigator.mediaDevices?.getUserMedia;

/**
 * `ui.state(nome)`: ligando, ouvindo, pensando ou falando. `ui.heard()` abre a fala dela e devolve quem recebe o texto.
 * `ui.said(texto)`: fala da assistente. `ui.screen(nome)`: ações da tela. `ui.actions(lista)`: cartões. `ui.end(aviso)`: acabou.
 */
export function startLive(ui) {
  const pc = new RTCPeerConnection(), dc = pc.createDataChannel('oai-events'), sound = new Audio(), hearing = new Map();
  let mic, over = false, active = false, again = false, playing = false, speaking = false, leaving = false, last = Date.now(), limit;
  sound.autoplay = true;
  const emit = (e) => { if (dc.readyState === 'open') dc.send(JSON.stringify(e)); };
  const reply = () => { if (active) again = true; else { active = true; emit({ type: 'response.create' }); } };

  function stop(notice = '') {
    if (over) return;
    over = true;
    clearInterval(watch); clearTimeout(limit); clearTimeout(opening);
    mic?.getTracks().forEach((t) => t.stop());
    dc.close(); pc.close(); sound.srcObject = null;
    ui.end(notice);
  }
  const watch = setInterval(() => {
    if (playing || speaking || active) last = Date.now();
    else if (Date.now() - last > IDLE) stop('Desliguei por silêncio. Toque para conversar de novo.');
  }, 3000);
  const opening = setTimeout(() => stop('A conversa ao vivo não conectou. Verifique a internet e tente de novo.'), 30_000);

  const spend = (body) => admin('/live/usage', 'POST', body).then((r) => { if (r.stop) stop('O limite de gasto com voz deste mês foi atingido.'); }).catch(() => {});

  async function act({ name, call_id: id, arguments: args }) {
    let output;
    try {
      if (name === 'encerrar_conversa') { leaving = true; output = 'Desligando.'; }
      else if (/_preparados$/.test(name)) output = await ui.screen(name);
      else {
        const r = await admin('/live/tool', 'POST', { name, args: JSON.parse(args || '{}') });
        if (r.actions.length) ui.actions(r.actions);
        ({ output } = r);
      }
    } catch (e) { output = { erro: e.message }; }
    emit({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: id, output: JSON.stringify(output) } });
  }

  async function finished(r) {
    active = false;
    if (r.usage) spend({ usage: r.usage });
    if (r.status === 'failed') { stop('A assistente parou de responder. Tente de novo em instantes.'); return; }
    const calls = (r.output ?? []).filter((x) => x.type === 'function_call' && x.status === 'completed');
    if (calls.length) {
      ui.state('pensando');
      for (const c of calls) await act(c);
      if (over) return;
      if (!leaving) { reply(); return; }
    }
    if (leaving) { if (!playing) stop(); return; }
    if (again) { again = false; reply(); }
    else if (!playing) ui.state('ouvindo');
  }

  dc.onopen = () => { clearTimeout(opening); last = Date.now(); ui.state('ouvindo'); };
  dc.onclose = () => stop('A conversa foi encerrada.');
  dc.onmessage = ({ data }) => {
    const e = JSON.parse(data);
    switch (e.type) {
      case 'input_audio_buffer.speech_started': speaking = true; ui.state('ouvindo'); break;
      case 'input_audio_buffer.speech_stopped': speaking = false; last = Date.now(); break;
      case 'input_audio_buffer.committed': hearing.set(e.item_id, ui.heard()); break;
      case 'conversation.item.input_audio_transcription.completed':
        hearing.get(e.item_id)?.(e.transcript?.trim() ?? ''); hearing.delete(e.item_id);
        if (e.usage?.seconds) spend({ seconds: e.usage.seconds });
        break;
      case 'conversation.item.input_audio_transcription.failed': hearing.get(e.item_id)?.(''); hearing.delete(e.item_id); break;
      case 'response.created': active = true; ui.state('pensando'); break;
      case 'response.output_audio_transcript.done': if (e.transcript) ui.said(e.transcript); break;
      case 'output_audio_buffer.started': playing = true; ui.state('falando'); break;
      case 'output_audio_buffer.stopped': case 'output_audio_buffer.cleared':
        playing = false; last = Date.now();
        if (leaving && !active) stop(); else if (!active) ui.state('ouvindo');
        break;
      case 'response.done': finished(e.response); break;
      case 'error': console.warn('Voz ao vivo:', e.error?.code, e.error?.message); break;
      default:
    }
  };
  pc.ontrack = (e) => { [sound.srcObject] = e.streams; sound.play().catch(() => {}); };
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') stop('A conexão caiu. Toque para conversar de novo.'); };

  (async () => {
    ui.state('ligando');
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) { stop(e.name === 'NotAllowedError' ? 'Permita o uso do microfone para conversar.' : 'Não encontrei o microfone deste aparelho.'); return; }
    if (over) { mic.getTracks().forEach((t) => t.stop()); return; }
    try {
      pc.addTrack(mic.getAudioTracks()[0], mic);
      await pc.setLocalDescription(await pc.createOffer());
      const { sdp, minutes } = await admin('/live', 'POST', { sdp: pc.localDescription.sdp });
      if (over) return;
      limit = setTimeout(() => stop('A conversa chegou ao tempo máximo. Toque para continuar em outra.'), minutes * 60_000 - 5000);
      await pc.setRemoteDescription({ type: 'answer', sdp });
    } catch (e) { stop(e.message); }
  })();

  return {
    stop,
    /** Texto digitado durante a conversa. */
    write(text) { last = Date.now(); emit({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }); reply(); },
    /** Conta o que ela fez tocando na tela, sem pedir resposta. */
    tell(text) { emit({ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text }] } }); },
  };
}

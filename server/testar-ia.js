// Confere a chave e o modelo com uma pergunta curta, usando as ferramentas de verdade. Custa menos de dois centavos de dólar.
import { MODELS, anthropic } from './ia.js';
import { TOOLS as chat } from './conversa.js';
import { TOOLS as command } from './comando.js';

const { ANTHROPIC_API_KEY: key, IA_MODELO: model = MODELS[0] } = process.env;
if (!key) { console.error('Sem chave da IA.'); process.exit(1); }
try {
  for (const tools of [chat, command]) {
    const r = await anthropic(key, model || MODELS[0])({ max_tokens: 2000, output_config: { effort: 'low' }, cache_control: { type: 'ephemeral' }, tools,
      system: [{ type: 'text', text: 'Você atende um salão. Responda em uma frase curta, sem usar ferramentas.' }],
      messages: [{ role: 'user', content: 'Oi, tudo bem?' }, { role: 'system', content: 'Agora: teste de instalação.' }] });
    if (!['end_turn', 'tool_use'].includes(r.stop_reason)) throw new Error(`resposta interrompida: ${r.stop_reason}`);
  }
  console.log('IA funcionando.');
} catch (e) {
  const why = { 401: 'A chave não foi aceita. Confira se copiou inteira.', 403: 'A chave não tem permissão para este modelo.', 404: 'O modelo escolhido não está disponível para esta conta.', 429: 'Limite de uso atingido. Espere um pouco ou aumente o limite na conta da Anthropic.' }[e.status];
  console.error(why ?? `A IA respondeu com erro${e.status ? ` ${e.status}` : ''}: ${String(e.message).slice(0, 300)}`);
  if (/credit balance/i.test(e.message)) console.error('Adicione créditos em platform.claude.com > Billing.');
  process.exit(1);
}

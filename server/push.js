import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';

const b64 = (v) => Buffer.from(v).toString('base64url');

export function newVapidKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]);
  return { public: b64(point), jwk: privateKey.export({ format: 'jwk' }) };
}

export function vapidHeader(endpoint, keys, subject, now = Date.now()) {
  const data = `${b64('{"typ":"JWT","alg":"ES256"}')}.${b64(JSON.stringify({
    aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject,
  }))}`;
  const key = createPrivateKey({ key: keys.jwk, format: 'jwk' });
  return `vapid t=${data}.${b64(sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' }))}, k=${keys.public}`;
}

/**
 * Envia só um "toque", sem conteúdo: nenhum dado de cliente passa por Google, Apple ou Mozilla.
 * O aparelho busca o texto no próprio servidor. Devolve false se a inscrição não existe mais.
 */
export async function ring(endpoint, keys, subject, fetcher = fetch) {
  const res = await fetcher(endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: vapidHeader(endpoint, keys, subject), TTL: '86400', Urgency: 'high' },
  });
  if (!res.ok && res.status !== 404 && res.status !== 410) console.error(`Aviso não entregue: HTTP ${res.status}`);
  return res.status !== 404 && res.status !== 410;
}

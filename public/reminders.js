// Lembretes no próprio celular (Android e iOS): um dia e duas horas antes, sem servidor de push.
import { fmt } from './ui.js';

const cap = window.Capacitor;
const call = (method, options = {}) => cap.nativePromise('LocalNotifications', method, options);
const HOUR = 36e5;

export function planReminders(bookings, now = Date.now()) {
  return bookings.filter((a) => ['scheduled', 'confirmed'].includes(a.status))
    .flatMap((a) => [24, 2].map((h) => ({ a, at: new Date(Date.parse(a.at) - h * HOUR) })))
    .filter((r) => r.at > now)
    .map(({ a, at }, i) => ({ id: i + 1, title: a.service, body: `${fmt.long(a.start)}, às ${fmt.time(a.start)}`,
      isExactNotification: false, schedule: { at, allowWhileIdle: true } }));
}

/** ask: só pede permissão depois que a pessoa agenda, quando o pedido faz sentido. */
export async function syncReminders(bookings, ask = false) {
  if (!cap?.isNativePlatform?.()) return;
  try {
    let { display } = await call('checkPermissions');
    if (display !== 'granted' && ask) ({ display } = await call('requestPermissions'));
    if (display !== 'granted') return;
    const { notifications: pending } = await call('getPending');
    if (pending.length) await call('cancel', { notifications: pending.map(({ id }) => ({ id })) });
    const notifications = planReminders(bookings);
    if (notifications.length) await call('schedule', { notifications });
  } catch (e) { console.warn('Lembretes indisponíveis', e); }
}

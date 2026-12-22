// Contas de preço e tempo. O servidor e as telas usam este mesmo arquivo.
export const METHODS = { pix: 'Pix', cash: 'Dinheiro', debit: 'Débito', credit: 'Crédito' };

/** Soma os procedimentos escolhidos, ajustando os que variam com o comprimento do cabelo. */
export function quote(services, size) {
  const items = services.map((s) => {
    const extra = s.sized && size ? size : { pct: 0, minutes: 0 };
    const grow = (cents) => (extra.pct ? Math.round((cents * (100 + extra.pct)) / 10_000) * 100 : cents);
    return { service_id: s.id, name: s.name, duration: s.duration + extra.minutes,
      price_cents: s.price_cents == null ? null : grow(s.price_cents), cost_cents: grow(s.cost_cents ?? 0) };
  });
  const sum = (key) => items.reduce((n, i) => n + i[key], 0);
  return { items, duration: sum('duration'), cost_cents: sum('cost_cents'),
    price_cents: items.some((i) => i.price_cents == null) ? null : sum('price_cents') };
}

/** Quanto custa cada hora de trabalho: despesas do mês mais o que a profissional quer receber. */
export const hourCost = (p) => (p.hours > 0 ? (p.monthly_cents + p.income_cents) / p.hours : 0);
/** Imposto mais a maior taxa de recebimento, para o preço valer em qualquer forma de pagamento. */
export const feeRate = (p) => (p.tax + Math.max(...Object.values(p.fees))) / 100;

/** Preço mínimo (empata) e sugerido (com a margem), arredondados para cima de 5 em 5 reais. */
export function suggest({ duration, cost_cents }, p) {
  const base = cost_cents + (hourCost(p) * duration) / 60;
  const up = (v) => Math.ceil(Math.round(v) / 500) * 500;
  return { base, min: up(base / (1 - feeRate(p))), ideal: up(base / (1 - feeRate(p) - p.margin / 100)) };
}
/** Margem real de um preço, em porcentagem. */
export const marginOf = (price, service, p) => Math.round(((price * (1 - feeRate(p)) - suggest(service, p).base) / price) * 100);

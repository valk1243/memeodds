// Binary LMSR market maker. Prices are always between 0 and 1 and YES + NO = 1.
// q = shares sold of each side, b = depth. The house's worst case is bounded: b * ln(1 / p0) where p0 is the
// seed price of the side that wins, so a market's subsidy is known before it opens.
const lse = (x, y) => { const m = Math.max(x, y); return m + Math.log(Math.exp(x - m) + Math.exp(y - m)); };

export const cost = (m) => m.b * lse(m.qy / m.b, m.qn / m.b);
export const priceYes = (m) => 1 / (1 + Math.exp((m.qn - m.qy) / m.b));

// seed a market at probability p (clamped so nothing opens at 0 or 100)
export function seed(p, b) {
  const pc = Math.min(0.94, Math.max(0.06, p));
  return { b, qy: b * Math.log(pc / (1 - pc)), qn: 0 };
}
export const worstLoss = (m) => {
  const p = priceYes(m);
  return m.b * Math.log(1 / Math.min(p, 1 - p));
};

// spend `usd` (after fee) on side → shares received
export function sharesFor(m, side, usd) {
  const k = side === 'yes' ? 'qy' : 'qn', o = side === 'yes' ? 'qn' : 'qy';
  const c = cost(m);
  // e^{q'/b} = e^{(C+usd)/b} - e^{o/b}
  const t = (c + usd) / m.b, ob = m[o] / m.b;
  const qNew = m.b * (t + Math.log1p(-Math.exp(ob - t)));
  return qNew - m[k];
}
// sell `shares` of side → usd back (before fee)
export function refundFor(m, side, shares) {
  const k = side === 'yes' ? 'qy' : 'qn';
  const after = { ...m, [k]: m[k] - shares };
  return cost(m) - cost(after);
}
export function apply(m, side, shares) {
  const k = side === 'yes' ? 'qy' : 'qn';
  m[k] += shares;
  return m;
}

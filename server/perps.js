// Perps: leveraged long/short positions on majors and the biggest memecoins. The house is the counterparty,
// collateral is test USDC (practice balance until the house is funded, then real devnet USDC).
//
// How it works, per position:
//   size = collateral x leverage, PnL = size x (mark / entry - 1) for longs, the mirror for shorts.
//   Funding moves every hour from the crowded side to the other side (the house pays or collects the gap).
//   Liquidation when equity (collateral + PnL - funding) falls to the maintenance margin. What is left goes to
//   the insurance fund. Take-profit / stop-loss close the position when the mark price crosses them.
// Safety: per-market caps on one position and on the house's net exposure, a wider spread on thin coins,
// and memecoin marks use the median of the last 3 price reads so one wick cannot liquidate anyone.
import crypto from 'node:crypto';
import { config } from './config.js';
import { db, save } from './store.js';
import { MAJORS } from './majors.js';
import * as chain from './chain.js';

const bad = (m, s = 400) => Object.assign(new Error(m), { status: s });
const HOUR = 36e5;
const P = () => (db.perps ||= { positions: {}, closed: [], feed: [], funding: {}, marks: {}, insurance: 0, volume: 0, fees: 0, liquidations: 0 });
const paper = (w) => (db.paper ||= {}, db.paper[w] ??= 1000);
const r2 = (x) => Math.round(x * 100) / 100;

// ---------- which markets get perps ----------
const MAJOR_LEV = { BTC: 20, ETH: 20, SOL: 15 };
const MEME = { blue: { lev: 5, maxPos: 5000, maxNet: 15000, spread: 0.002 }, established: { lev: 3, maxPos: 2000, maxNet: 6000, spread: 0.003 } };
export function spec(c) {
  if (!c) return null;
  if (c.major) { const lev = MAJOR_LEV[c.symbol] || 10; return { lev, maxPos: lev >= 15 ? 100000 : 50000, maxNet: lev >= 15 ? 500000 : 200000, spread: 0.0005, mmr: 1 / (2 * lev), kind: 'major' }; }
  const m = MEME[c.tier]; if (!m || !c.eligible || !c.tracked) return null;
  return { ...m, mmr: 1 / (2 * m.lev), kind: 'meme' };
}
// coins with open positions keep being priced even if they drop out of the listing, so nobody gets stuck
export const heldMints = () => [...new Set(Object.values(P().positions).map((p) => p.mint))];
export const perpCoins = () => Object.values(db.coins).filter((c) => spec(c) && c.price > 0);

// ---------- prices ----------
const fresh = (c) => c && c.price > 0 && Date.now() - (c.major ? c.priceAt || 0 : c.at || 0) < 3 * 60e3;
export function mark(c) {
  if (c.major) return c.price;
  const a = P().marks[c.mint] || [];
  if (a.length < 3) return c.price;
  const s = [...a].sort((x, y) => x - y); return s[1]; // median of the last 3 reads
}
// price history for the chart: majors store price; memecoins store market cap, which scales to price (fixed supply)
export function priceHistory(c, hours = 24) {
  const h = (db.history[c.mint] || []).filter(([t]) => t > Date.now() - hours * HOUR);
  if (c.major) return h;
  const k = c.mc > 0 ? c.price / c.mc : 0;
  return h.map(([t, v]) => [t, v * k]);
}

// ---------- open interest + funding ----------
function oi(mint) {
  let long = 0, short = 0;
  for (const p of Object.values(P().positions)) if (p.mint === mint) (p.side === 'long' ? (long += p.size) : (short += p.size));
  return { long, short };
}
// hourly funding rate: positive = longs pay shorts. Grows with how lopsided open interest is, capped at 0.05%/h.
export function fundingRate(mint) {
  const { long, short } = oi(mint);
  const r = 0.0003 * (long - short) / (long + short + 20000);
  return Math.max(-0.0005, Math.min(0.0005, r + 0.0000125)); // small base rate (about 0.01% per 8h) like most venues
}
const cum = (mint) => (P().funding[mint] ||= { cum: 0, at: Date.now() });
function accrueFunding() {
  for (const c of perpCoins()) {
    const f = cum(c.mint), dt = (Date.now() - f.at) / HOUR;
    f.cum += fundingRate(c.mint) * dt; f.at = Date.now();
  }
}

// ---------- position math ----------
const dir = (side) => (side === 'long' ? 1 : -1);
function state(p, c) {
  const m = mark(c), d = dir(p.side);
  const pnl = p.size * d * (m / p.entry - 1);
  const funding = p.size * d * (cum(p.mint).cum - p.cum0); // positive = this position paid
  const equity = p.collateral + pnl - funding;
  const mm = p.size * p.mmr;
  // price where equity hits maintenance: collateral + size*d*(x/entry - 1) - funding = mm
  const liq = p.entry * (1 + d * (mm + funding - p.collateral) / p.size);
  return { mark: m, pnl, funding, equity, mm, liq: Math.max(0, liq), roe: pnl / p.collateral, marginRatio: mm / Math.max(1e-9, equity) };
}

export function quote({ mint, side, collateral, lev }) {
  const c = db.coins[mint], s = spec(c);
  if (!s) throw bad('No perp market for that coin.', 404);
  if (!['long', 'short'].includes(side)) throw bad('Pick long or short.');
  collateral = Number(collateral); lev = Number(lev);
  if (!(collateral > 0)) throw bad('Enter how much to put in.');
  if (!(lev >= 1) || lev > s.lev) throw bad(`Leverage on ${c.symbol} goes up to ${s.lev}x.`);
  const size = collateral * lev, m = mark(c), d = dir(side);
  // spread plus price impact that grows with size relative to the market's cap
  const impact = s.spread + 0.003 * (size / s.maxPos);
  const entry = m * (1 + d * impact);
  const fee = size * config.PERP_FEE_BPS / 1e4;
  const cl = collateral - fee; // fee comes out of the collateral
  const mm = size * s.mmr;
  const liq = entry * (1 - d * (cl - mm) / size);
  const { long, short } = oi(mint);
  const net = Math.abs((side === 'long' ? long + size : long) - (side === 'short' ? short + size : short));
  return { mint, symbol: c.symbol, side, collateral, lev, size, mark: m, entry, fee, liq: Math.max(0, liq), mmr: s.mmr, maxLev: s.lev, maxPos: s.maxPos,
    funding: fundingRate(mint), overPos: size > s.maxPos, overNet: net > s.maxNet, roomNet: Math.max(0, s.maxNet - Math.abs(long - short)), stale: !fresh(c) };
}

function guardOpen(q, wallet) {
  if (q.stale) throw bad('Price feed for this coin is catching up. Try again in a moment.');
  if (q.collateral < 5) throw bad('Minimum is $5.');
  if (q.overPos) throw bad(`Biggest position on ${q.symbol} is $${q.maxPos.toLocaleString()}.`);
  if (q.overNet) throw bad(`${q.symbol} is too one-sided right now. Try a smaller size or the other side.`);
  const mine = Object.values(P().positions).filter((p) => p.wallet === wallet);
  if (mine.length >= 20) throw bad('You can hold up to 20 positions at once.');
}
function checkTpSl(side, entry, tp, sl, liq) {
  const d = dir(side);
  if (tp != null && tp !== '' && (Number(tp) - entry) * d <= 0) throw bad(`Take profit has to be ${d > 0 ? 'above' : 'below'} the entry price.`);
  if (sl != null && sl !== '' && (Number(sl) - entry) * d >= 0) throw bad(`Stop loss has to be ${d > 0 ? 'below' : 'above'} the entry price.`);
  if (sl != null && sl !== '' && liq && (Number(sl) - liq) * d <= 0) throw bad('Stop loss is past your liquidation price, so it would never fire.');
}

function record(q, wallet, tp, sl, sig) {
  const c = db.coins[q.mint], s = spec(c);
  const p = { id: crypto.randomBytes(6).toString('hex'), wallet, mint: q.mint, symbol: c.symbol, major: !!c.major, image: c.image || null, side: q.side,
    size: q.size, collateral: q.collateral - q.fee, lev: q.lev, entry: q.entry, mmr: s.mmr, cum0: cum(q.mint).cum, openedAt: Date.now(),
    fees: q.fee, tp: tp ? Number(tp) : null, sl: sl ? Number(sl) : null, sig: sig || null };
  P().positions[p.id] = p;
  const pp = P(); pp.volume += q.size; pp.fees += q.fee;
  db.totals.fees += q.fee; db.totals.volume += q.size;
  feed({ type: 'open', symbol: p.symbol, side: p.side, lev: p.lev, size: p.size, wallet });
  save('perps'); save('totals');
  return p;
}
function feed(e) { const f = P().feed; f.unshift({ at: Date.now(), ...e }); if (f.length > 200) f.length = 200; }

// ---------- open ----------
export function openPaper(wallet, body) {
  const q = quote(body); guardOpen(q, wallet); checkTpSl(q.side, q.entry, body.tp, body.sl, q.liq);
  if (paper(wallet) < q.collateral) throw bad('Not enough test balance.');
  db.paper[wallet] -= q.collateral; save('positions');
  return { position: record(q, wallet, body.tp, body.sl), balance: db.paper[wallet] };
}
const pending = new Map();
export async function buildOpen(wallet, body) {
  const q = quote(body); guardOpen(q, wallet); checkTpSl(q.side, q.entry, body.tp, body.sl, q.liq);
  const built = await chain.buildDeposit({ wallet, usd: q.collateral });
  const id = crypto.randomBytes(8).toString('hex');
  pending.set(id, { wallet, body, q, tx: built.tx, exp: Date.now() + 60e3 });
  return { quoteId: id, tx: built.tx, quote: q };
}
export async function sendOpen(quoteId, signed) {
  const p = pending.get(quoteId); if (!p || p.exp < Date.now()) throw bad('Quote expired. Try again.');
  pending.delete(quoteId);
  if (!chain.sameMessage(signed, p.tx)) throw bad('Signed transaction does not match the quote.');
  const now = quote(p.body);
  if (Math.abs(now.entry / p.q.entry - 1) > 0.01) throw bad('Price moved more than 1%. Get a new quote.');
  const sig = await chain.relay(signed);
  return { position: record(p.q, p.wallet, p.body.tp, p.body.sl, sig) };
}

// ---------- close (full or part), liquidate ----------
async function pay(wallet, usd, onchain) {
  if (!(usd > 0)) return null;
  if (onchain) return chain.payOut(wallet, usd);
  paper(wallet); db.paper[wallet] += usd; save('positions'); return null;
}
async function closeOne(p, fraction, reason, onchain) {
  const c = db.coins[p.mint], st = state(p, c), f = Math.min(1, Math.max(0.01, fraction));
  // closing pays the spread on the way out too
  const s = spec(c) || { spread: 0.002 };
  const exitMark = st.mark * (1 - dir(p.side) * s.spread);
  const pnl = p.size * f * dir(p.side) * (exitMark / p.entry - 1);
  const fee = p.size * f * config.PERP_FEE_BPS / 1e4;
  const funding = st.funding * f;
  const back = Math.max(0, p.collateral * f + pnl - funding - fee);
  const sig = await pay(p.wallet, back, onchain);
  const done = { ...p, size: p.size * f, collateral: p.collateral * f, closedAt: Date.now(), exit: exitMark, pnl: r2(pnl - funding - fee - p.fees * f), paidOut: r2(back), reason, closeSig: sig };
  P().closed.unshift(done); if (P().closed.length > 5000) P().closed.length = 5000;
  if (f >= 0.999) delete P().positions[p.id];
  else { p.size *= 1 - f; p.collateral *= 1 - f; p.fees *= 1 - f; }
  const pp = P(); pp.volume += done.size; pp.fees += fee; db.totals.fees += fee; db.totals.volume += done.size;
  feed({ type: reason === 'manual' ? 'close' : reason, symbol: p.symbol, side: p.side, lev: p.lev, size: done.size, pnl: done.pnl, wallet: p.wallet });
  save('perps'); save('totals');
  return done;
}
export async function close(wallet, id, fraction = 1, onchain = false) {
  const p = P().positions[id];
  if (!p || p.wallet !== wallet) throw bad('Position not found.', 404);
  if (!fresh(db.coins[p.mint])) throw bad('Price feed is catching up. Try again in a moment.');
  return closeOne(p, Number(fraction) || 1, 'manual', onchain);
}
export function setTpSl(wallet, id, tp, sl) {
  const p = P().positions[id]; if (!p || p.wallet !== wallet) throw bad('Position not found.', 404);
  const st = state(p, db.coins[p.mint]);
  checkTpSl(p.side, st.mark, tp, sl, st.liq);
  p.tp = tp ? Number(tp) : null; p.sl = sl ? Number(sl) : null; save('perps');
  return pub(p);
}
function liquidate(p, st) {
  // whatever equity is left goes to the insurance fund; if it went negative the fund absorbs it
  P().insurance += st.equity; P().liquidations++;
  P().closed.unshift({ ...p, closedAt: Date.now(), exit: st.mark, pnl: r2(-p.collateral - p.fees), paidOut: 0, reason: 'liquidated' });
  delete P().positions[p.id];
  feed({ type: 'liquidated', symbol: p.symbol, side: p.side, lev: p.lev, size: p.size, pnl: r2(-p.collateral - p.fees), wallet: p.wallet });
}

// every engine tick: update marks, accrue funding, run liquidations and TP/SL
export async function perpTick(onchain) {
  const pp = P();
  for (const c of perpCoins()) if (!c.major && fresh(c)) { const a = (pp.marks[c.mint] ||= []); a.push(c.price); if (a.length > 3) a.shift(); }
  accrueFunding();
  for (const p of Object.values(pp.positions)) {
    const c = db.coins[p.mint]; if (!fresh(c)) continue; // never liquidate on a stale price
    const st = state(p, c);
    if (st.equity <= st.mm) { liquidate(p, st); continue; }
    const d = dir(p.side);
    try {
      if (p.tp && (st.mark - p.tp) * d >= 0) await closeOne(p, 1, 'take-profit', onchain);
      else if (p.sl && (st.mark - p.sl) * d <= 0) await closeOne(p, 1, 'stop-loss', onchain);
    } catch (e) { console.error('[memeodds] perp tp/sl', e.message); }
  }
  save('perps');
}

// ---------- views ----------
export function pub(p) { const c = db.coins[p.mint]; if (!c?.price) return { ...p, mark: p.entry, pnl: 0, funding: 0, equity: p.collateral, value: p.collateral, liq: null, roe: 0 }; const st = state(p, c); return { ...p, ...st, value: st.equity }; }
export function marketView(c) {
  const s = spec(c), { long, short } = oi(c.mint);
  return { mint: c.mint, symbol: c.symbol, name: c.name, image: c.image, major: !!c.major, tier: c.tier, price: mark(c), index: c.price, ch1: c.ch1, ch24: c.ch24,
    maxLev: s.lev, maxPos: s.maxPos, oiLong: long, oiShort: short, funding: fundingRate(c.mint), mmr: s.mmr, fresh: fresh(c) };
}
export const listMarkets = () => perpCoins().sort((a, b) => (b.major - a.major) || (b.mc || 0) - (a.mc || 0)).map(marketView);
export function mine(wallet) {
  return { open: Object.values(P().positions).filter((p) => p.wallet === wallet).map(pub), closed: P().closed.filter((p) => p.wallet === wallet).slice(0, 50) };
}
export const stats = () => { const pp = P(); return { volume: pp.volume, fees: pp.fees, insurance: pp.insurance, liquidations: pp.liquidations, open: Object.keys(pp.positions).length, feed: pp.feed.slice(0, 30) }; };
export function realized() { const by = {}; for (const p of P().closed) by[p.wallet] = (by[p.wallet] || 0) + p.pnl; for (const p of Object.values(P().positions)) { if (!db.coins[p.mint]?.price) continue; const st = state(p, db.coins[p.mint]); by[p.wallet] = (by[p.wallet] || 0) + st.pnl - st.funding - p.fees; } return by; }

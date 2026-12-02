// Quotes, trades, caps and redemption. On-chain mode: every trade is one atomic devnet transaction the user
// signs (see chain.js). Paper mode (house not funded yet): same pricing and caps, balances kept here.
import crypto from 'node:crypto';
import { config } from './config.js';
import { db, save } from './store.js';
import { priceYes, sharesFor, refundFor, apply } from './amm.js';
import * as chain from './chain.js';

const bad = (m, s = 400) => Object.assign(new Error(m), { status: s });
const fee = (x) => x * config.FEE_BPS / 1e4;
const r6 = (x) => Math.floor(x * 1e6) / 1e6;
export const mode = { onchain: false, checkedAt: 0, houseSol: 0 };
export async function checkMode() {
  if (!chain.house || !config.USDC_MINT) { mode.onchain = false; return mode; }
  mode.houseSol = await chain.solBal(chain.house.publicKey);
  mode.onchain = mode.houseSol > 0.05; mode.checkedAt = Date.now();
  return mode;
}

const pos = (w, id) => ((db.positions[w] ||= {})[id] ||= { yes: 0, no: 0, cost: 0, paid: 0 });
const paper = (w) => (db.paper ||= {}, db.paper[w] ??= 1000);

export function quote(m, side, action, amount) {
  if (!m) throw bad('Market not found.', 404);
  if (!['yes', 'no'].includes(side)) throw bad('Pick Yes or No.');
  if (!(amount > 0)) throw bad('Enter an amount.');
  const pBefore = priceYes(m.amm);
  if (action === 'buy') {
    const usd = amount, net = usd - fee(usd);
    const shares = r6(sharesFor(m.amm, side, net));
    const after = apply({ ...m.amm }, side, shares);
    const room = m.cap - m.oi[side];
    return { action, side, usd, fee: fee(usd), shares, avg: usd / shares, pBefore, pAfter: priceYes(after), payout: shares, room: Math.max(0, room), overCap: shares > room };
  }
  const shares = amount, gross = refundFor(m.amm, side, shares), usd = r6(gross - fee(gross));
  const after = apply({ ...m.amm }, side, -shares);
  return { action, side, shares, usd, fee: fee(gross), avg: usd / shares, pBefore, pAfter: priceYes(after) };
}

function guard(m, wallet, q) {
  if (m.status !== 'open' || Date.now() >= m.closesAt) throw bad('Trading on this market has closed.');
  if (q.action === 'buy') {
    if (q.usd < 1) throw bad('Minimum trade is $1.');
    if (q.overCap) throw bad(`This market only takes $${Math.floor(q.room)} more on ${q.side.toUpperCase()}. Caps keep anyone from moving the coin to win.`);
    const mine = pos(wallet, m.id)[q.side] + q.shares;
    if (mine > m.cap * 0.25) throw bad(`One wallet can hold at most ${Math.floor(m.cap * 0.25)} ${q.side.toUpperCase()} shares here.`);
  } else if (pos(wallet, m.id)[q.side] < q.shares - 1e-6) throw bad('You do not have that many shares.');
}

function record(m, wallet, q, sig) {
  apply(m.amm, q.side, q.action === 'buy' ? q.shares : -q.shares);
  m.oi[q.side] += q.action === 'buy' ? q.shares : -q.shares;
  m.volume += q.usd; m.trades++;
  const p = pos(wallet, m.id);
  if (q.action === 'buy') { p[q.side] += q.shares; p.cost += q.usd; } else { p[q.side] -= q.shares; p.cost = Math.max(0, p.cost - q.usd); }
  const t = { at: Date.now(), id: m.id, mint: m.mint, symbol: m.symbol, wallet, action: q.action, side: q.side, shares: q.shares, usd: q.usd, price: priceYes(m.amm), sig: sig || null };
  db.trades.unshift(t); if (db.trades.length > 5000) db.trades.length = 5000;
  db.totals.volume += q.usd; db.totals.fees += q.fee; db.totals.trades++;
  save('markets'); save('positions'); save('trades'); save('totals');
  return t;
}

// ---------- paper mode ----------
export function paperTrade(m, wallet, side, action, amount) {
  const q = quote(m, side, action, amount); guard(m, wallet, q);
  if (action === 'buy') { if (paper(wallet) < q.usd) throw bad('Not enough test balance.'); db.paper[wallet] -= q.usd; }
  else db.paper[wallet] += q.usd;
  save('positions');
  return { trade: record(m, wallet, q), balance: db.paper[wallet] };
}

// ---------- on-chain mode ----------
const pending = new Map(); // quoteId -> { mid, wallet, q, tx, exp }
const locks = new Map();
const withLock = (k, fn) => { const prev = locks.get(k) || Promise.resolve(); const next = prev.then(fn, fn); locks.set(k, next.catch(() => {})); return next; };

export async function buildTrade(m, wallet, side, action, amount) {
  if (!chain.isAddr(wallet)) throw bad('Connect a wallet first.');
  const q = quote(m, side, action, amount); guard(m, wallet, q);
  if (!m.yesMint) await withLock('mints:' + m.id, async () => { if (!m.yesMint) { const r = await chain.createOutcomeMints(); m.yesMint = r.yesMint; m.noMint = r.noMint; save('markets'); } });
  const outMint = side === 'yes' ? m.yesMint : m.noMint;
  const built = action === 'buy' ? await chain.buildBuy({ wallet, outMint, payUsd: q.usd, shares: q.shares }) : await chain.buildSell({ wallet, outMint, shares: q.shares, getUsd: q.usd });
  const id = crypto.randomBytes(8).toString('hex');
  pending.set(id, { mid: m.id, wallet, q, tx: built.tx, exp: Date.now() + 60e3 });
  return { quoteId: id, tx: built.tx, quote: q };
}
export async function sendTrade(quoteId, signedB64) {
  const p = pending.get(quoteId); if (!p || p.exp < Date.now()) throw bad('Quote expired. Try again.');
  pending.delete(quoteId);
  if (!chain.sameMessage(signedB64, p.tx)) throw bad('Signed transaction does not match the quote.');
  const m = db.markets[p.mid];
  return withLock(m.id, async () => {
    guard(m, p.wallet, p.q);
    // price moved too far since the quote? refuse before anything is sent
    const now = quote(m, p.q.side, p.q.action, p.q.action === 'buy' ? p.q.usd : p.q.shares);
    if (p.q.action === 'buy' ? now.shares < p.q.shares * 0.98 : now.usd < p.q.usd * 0.98) throw bad('Price moved. Get a new quote.');
    const sig = await chain.relay(signedB64);
    return { trade: record(m, p.wallet, p.q, sig) };
  });
}

// ---------- after settlement ----------
export async function redeem(m, wallet) {
  if (m.status !== 'settled') throw bad('Not settled yet.');
  const p = pos(wallet, m.id);
  const yesV = m.result === 'void' ? m.finalPrice : m.result === 'yes' ? 1 : 0;
  const owed = r6(p.yes * yesV + p.no * (1 - yesV));
  if (!(owed > 0)) throw bad('Nothing to collect on this market.');
  if (!mode.onchain) { paper(wallet); db.paper[wallet] += owed; p.yes = 0; p.no = 0; p.paid += owed; db.totals.paid += owed; save('positions'); save('totals'); return { paid: owed, balance: db.paper[wallet] }; }
  // on chain: user burns both sides they hold, vault pays what is owed (built + co-signed like a sell)
  const winSide = yesV >= 0.5 ? 'yes' : 'no';
  const built = await chain.buildSell({ wallet, outMint: winSide === 'yes' ? m.yesMint : m.noMint, shares: p[winSide], getUsd: owed });
  const id = crypto.randomBytes(8).toString('hex');
  pending.set(id, { mid: m.id, wallet, q: { action: 'redeem', side: winSide, shares: p[winSide], usd: owed, fee: 0 }, tx: built.tx, exp: Date.now() + 60e3, redeem: true });
  return { quoteId: id, tx: built.tx, owed };
}
export async function sendRedeem(quoteId, signedB64) {
  const p = pending.get(quoteId); if (!p || !p.redeem || p.exp < Date.now()) throw bad('Expired. Try again.');
  pending.delete(quoteId);
  if (!chain.sameMessage(signedB64, p.tx)) throw bad('Signed transaction does not match.');
  const sig = await chain.relay(signedB64);
  const ps = pos(p.wallet, p.mid); ps.yes = 0; ps.no = 0; ps.paid += p.q.usd; db.totals.paid += p.q.usd; save('positions'); save('totals');
  return { paid: p.q.usd, sig };
}
export const paperBalance = (w) => paper(w);

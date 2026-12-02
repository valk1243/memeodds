// Tracks coins, keeps a minute-level market-cap history, opens markets for eligible coins, closes trading at
// each market's cutoff and settles from chain data. Nothing here is decided by a person.
import { config } from './config.js';
import { db, save } from './store.js';
import { snapshot, jupiter, jupDiscover, curve, holders, authorities, walletBalance, discover } from './feeds.js';
import { eligibility, tierOf, TIERS } from './tiers.js';
import { openMarketsFor } from './markets.js';
import { priceYes } from './amm.js';
import { refreshMajors, isMajor } from './majors.js';
import { perpTick, heldMints } from './perps.js';
import { mode as tradeMode } from './trade.js';

const MIN = 6e4, HOUR = 36e5;
// always-tracked Solana blue chips so the top tiers are never empty
export const SEEDS = [
  'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', // BONK
  'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', // WIF
  '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr', // POPCAT
  '9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump', // FARTCOIN
  'MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5', // MEW
  '2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv', // PENGU
];
// project tokens that show up in trending lists but are not memecoins
const DENY = new Set(['METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL', 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R', 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL', 'pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn', ...(process.env.DENY || '').split(',').filter(Boolean)]);
const MAX_PER_TIER = { major: 20, fresh: 10, runner: 10, established: 8, blue: 8 };
export const status = { lastTick: 0, lastDiscover: 0, solPrice: 0, ticks: 0, errors: 0 };

async function solPrice() {
  try { const j = await (await fetch('https://lite-api.jup.ag/price/v3?ids=So11111111111111111111111111111111111111112')).json(); return Number(j['So11111111111111111111111111111111111111112']?.usdPrice) || status.solPrice; } catch { return status.solPrice; }
}

// refresh one batch of coins; deep=true also pulls holders/curve/authorities
export async function refresh(mints, deep = false) {
  mints = mints.filter((m) => !isMajor(m)); // majors refresh from Pyth in refreshMajors
  if (!mints.length) return;
  // Jupiter first (mcap, total liquidity, holders, authorities, organic score); DexScreener for anything it misses
  const jup = await jupiter(mints);
  const missing = mints.filter((m) => !jup[m] || !(jup[m].mc > 0));
  const dex = missing.length ? await snapshot(missing) : {};
  for (const m of mints) {
    const s = jup[m]?.mc > 0 ? jup[m] : dex[m] ? { ...jup[m], ...dex[m] } : null; if (!s) continue;
    const c = db.coins[m] || (db.coins[m] = { mint: m, firstSeen: Date.now() });
    const keepCreated = c.createdAt;
    for (const [k, v] of Object.entries(s)) if (v !== null && v !== undefined) c[k] = v;
    if (keepCreated && (!s.createdAt || keepCreated < s.createdAt)) c.createdAt = keepCreated;
    if (DENY.has(m)) { c.eligible = false; c.tracked = false; continue; }
    c.stage = (s.launchpad === 'pump.fun' && !s.graduated) || s.dex === 'pumpfun' ? 'curve' : 'dex';
    c.solPrice = status.solPrice;
    if (c.stage === 'curve') {
      const cv = await curve(m);
      if (cv) { c.progress = cv.progress; c.creator = cv.creator; c.curveComplete = cv.complete; c.solToGrad = Math.max(0, 85 - cv.solIn); if (cv.complete) c.stage = 'dex'; }
      else c.stage = 'dex'; // no pump.fun curve account: treat as a normal DEX coin
    }
    if (deep && c.holders == null) { const h = await holders(m); if (h.count != null) { c.holders = h.count; c.top10 ??= h.top10; } }
    if (deep && c.authOk == null) { const a = await authorities(m); if (a) c.authOk = !a.mintAuthority && !a.freezeAuthority; }
    if (c.stage === 'curve' && c.creator && (!c.devAt || Date.now() - c.devAt > 2 * MIN)) { const b = await walletBalance(c.creator, m); if (b != null) { c.devHolds = b; c.devAt = Date.now(); } }
    const e = eligibility(c);
    c.eligible = e.ok; c.tier = e.tier?.key || null; c.checks = e.checks; c.checkedAt = Date.now();
    const h = db.history[m] || (db.history[m] = []);
    if (c.mc > 0) { h.push([Date.now(), c.mc]); while (h.length && h[0][0] < Date.now() - 26 * HOUR) h.shift(); }
  }
  save('coins'); save('history');
}

// ---------- settlement ----------
const window = (mint, from, to) => (db.history[mint] || []).filter(([t]) => t >= from && t <= to).map(([, v]) => v);
const held = (mint, test, mins = 10) => {
  const now = Date.now(), pts = (db.history[mint] || []).filter(([t]) => t >= now - mins * MIN);
  if (pts.length < Math.max(3, (mins * MIN / config.TICK_MS) * 0.5)) return false;
  if (now - pts[0][0] < mins * MIN * 0.9) return false;
  return pts.every(([, v]) => test(v));
};
const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);

function settle(m, result, note) {
  m.status = 'settled'; m.result = result; m.settledAt = Date.now(); m.note = note || null;
  m.finalPrice = result === 'yes' ? 1 : result === 'no' ? 0 : priceYes(m.amm);
  db.totals.settled++; save('markets'); save('totals');
  console.log(`[memeodds] settled ${m.symbol} "${m.question}" -> ${result}${note ? ' (' + note + ')' : ''}`);
}

export async function checkMarket(m) {
  const now = Date.now(), c = db.coins[m.mint];
  if (m.status === 'open' && now >= m.closesAt) { m.status = 'closed'; save('markets'); }
  if (m.status === 'settled' || m.status === 'void') return;
  const p = m.params || {};
  switch (m.kind) {
    case 'touch':
      if (held(m.mint, (v) => v >= p.target)) return settle(m, 'yes', 'held above target for 10 minutes');
      if (now >= m.endsAt) return settle(m, 'no');
      break;
    case 'drop':
      if (held(m.mint, (v) => v <= p.target)) return settle(m, 'yes', 'held below target for 10 minutes');
      if (now >= m.endsAt) return settle(m, 'no');
      break;
    case 'close':
      if (now >= m.endsAt) {
        const a = avg(window(m.mint, m.endsAt - 10 * MIN, m.endsAt + MIN));
        if (a == null) return settle(m, 'void', 'not enough price data at the deadline');
        return settle(m, a >= p.strike ? 'yes' : 'no', `10-minute average ${Math.round(a).toLocaleString()}`);
      }
      break;
    case 'updown': {
      const span = p.h >= 6 ? 10 : 5;
      if (m.refAvg == null && now >= m.createdAt + span * MIN) { m.refAvg = avg(window(m.mint, m.createdAt, m.createdAt + span * MIN)) ?? p.ref; save('markets'); }
      if (now >= m.endsAt) {
        const a = avg(window(m.mint, m.endsAt - span * MIN, m.endsAt + MIN));
        if (a == null || m.refAvg == null) return settle(m, 'void', 'not enough price data');
        return settle(m, a > m.refAvg ? 'yes' : 'no', `start ${Math.round(m.refAvg).toLocaleString()}, end ${Math.round(a).toLocaleString()}`);
      }
      break;
    }
    case 'grad':
      if (c?.curveComplete || c?.stage === 'dex') return settle(m, 'yes', 'bonding curve completed');
      if (now >= m.endsAt) return settle(m, 'no');
      break;
    case 'devsell':
      if (c?.devHolds != null && c.devHolds < p.baseline * 0.99) return settle(m, 'yes', `dev balance fell to ${Math.round(c.devHolds).toLocaleString()}`);
      if (c?.curveComplete || c?.stage === 'dex') return settle(m, 'no', 'graduated before any dev sell');
      if (now >= m.endsAt) return settle(m, 'no');
      break;
    case 'holders':
      if (now >= m.endsAt) {
        const h = await holders(m.mint, 0);
        if (h.count == null) return settle(m, 'void', 'holder count unavailable');
        return settle(m, h.count > p.target ? 'yes' : 'no', `${h.count.toLocaleString()} holders`);
      }
      break;
    case 'flip': {
      const ha = db.history[m.mint] || [], hb = db.history[p.rival] || [];
      const recent = ha.filter(([t]) => t >= now - 10 * MIN);
      if (recent.length >= 5 && now - recent[0][0] >= 9 * MIN) {
        const ok = recent.every(([t, v]) => { const b = hb.reduce((best, x) => (Math.abs(x[0] - t) < Math.abs(best[0] - t) ? x : best), [0, Infinity]); return Math.abs(b[0] - t) < 2 * MIN && v > b[1]; });
        if (ok) return settle(m, 'yes', `${m.symbol} stayed above ${p.rivalSymbol} for 10 minutes`);
      }
      if (now >= m.endsAt) return settle(m, 'no');
      break;
    }
  }
}

// ---------- loops ----------
async function tick() {
  status.ticks++;
  try {
    if (status.ticks % 6 === 1) status.solPrice = await solPrice();
    const live = new Set(Object.values(db.markets).filter((m) => m.status !== 'settled' && m.status !== 'void').flatMap((m) => [m.mint, m.params?.rival].filter(Boolean)));
    for (const m of heldMints()) live.add(m); // keep pricing coins with open perp positions
    await refresh([...live], false);
    try { await refreshMajors(); } catch (e) { console.error('[memeodds] majors', e.message); }
    // curve-tier markets were retired (migrated coins only): void any left over, which refunds at the last price
    for (const m of Object.values(db.markets)) if (m.tier === 'curve' && (m.status === 'open' || m.status === 'closed')) settle(m, 'void', 'curve markets retired, refunded');
    for (const m of Object.values(db.markets)) if (m.status === 'open' || m.status === 'closed') await checkMarket(m);
    try { await perpTick(tradeMode.onchain); } catch (e) { console.error('[memeodds] perps', e.message); }
    // keep every eligible coin stocked with markets
    for (const c of Object.values(db.coins)) if (c.eligible && c.tracked) openMarketsFor(c);
    status.lastTick = Date.now();
  } catch (e) { status.errors++; console.error('[memeodds] tick', e.message); }
}

async function discoverLoop() {
  try {
    const found = await discover();
    const all = [...new Set([...SEEDS, ...found, ...Object.values(db.coins).filter((c) => c.tracked).map((c) => c.mint)])];
    await refresh(all, false);
    // deep-check the most traded candidates per tier, then track the best that pass
    const cands = all.map((m) => db.coins[m]).filter((c) => c && c.mc > 0 && tierOf(c) && !c.major);
    const byTier = {};
    for (const c of cands) (byTier[tierOf(c).key] ||= []).push(c);
    const deep = [];
    for (const t of TIERS) deep.push(...(byTier[t.key] || []).sort((a, b) => (b.vol24 || 0) - (a.vol24 || 0)).slice(0, MAX_PER_TIER[t.key] + 4).map((c) => c.mint));
    await refresh(deep, true);
    for (const t of TIERS) {
      if (t.key === 'major') continue; // majors are always tracked
      const ok = Object.values(db.coins).filter((c) => c.tier === t.key && c.eligible).sort((a, b) => (b.vol24 || 0) - (a.vol24 || 0));
      ok.forEach((c, i) => { c.tracked = i < MAX_PER_TIER[t.key] || c.pinned || hasLive(c.mint); });
    }
    for (const c of Object.values(db.coins)) if (!c.eligible && !hasLive(c.mint) && !c.pinned) c.tracked = false;
    save('coins');
    status.lastDiscover = Date.now();
  } catch (e) { status.errors++; console.error('[memeodds] discover', e.message); }
}
const hasLive = (mint) => Object.values(db.markets).some((m) => m.mint === mint && m.status !== 'settled' && m.status !== 'void');

// someone pasted a CA: check it now and open markets if it qualifies
export async function checkCoin(mint) {
  await refresh([mint], true);
  const c = db.coins[mint];
  if (!c) return null;
  if (c.eligible) { c.tracked = true; c.pinned = true; openMarketsFor(c); save('coins'); }
  return c;
}

export function startEngine() {
  setTimeout(discoverLoop, 1000);
  setInterval(discoverLoop, config.DISCOVER_MS);
  setInterval(tick, config.TICK_MS);
  setTimeout(tick, 15000);
}

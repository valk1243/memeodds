// Which questions a coin gets depends on its size. A coin still on the pump.fun curve gets minutes-to-hours
// questions (graduation, next milestone, dev sells). A $50M coin gets Kalshi-style daily/weekly ladders and
// "flips its rival" questions. Thresholds are picked so the opening odds are real (roughly 15% to 70%), using
// the study in model.js, then rounded to numbers people actually say ("$1M", "$2.5M").
import crypto from 'node:crypto';
import { db, save } from './store.js';
import { tierOf, marketCap, fmtUsd, fmtPx } from './tiers.js';
import { seed } from './amm.js';
import { pCloseAbove, pTouch, pHalve, pDropTo, pUp, pFlip, pGraduate } from './model.js';

const HOUR = 36e5, MIN = 6e4;
// ---------- time in New York, the way Kalshi words it ----------
const etParts = (ms) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
const etOffset = (ms) => { const p = etParts(ms); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - Math.floor(ms / MIN) * MIN; };
export function etAt(dayOffset, hour, minute = 0, from = Date.now()) {
  const p = etParts(from);
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day + dayOffset, hour, minute);
  return wall - etOffset(wall);
}
const DAY = { Sun: 'Sunday', Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday' };
export const etLabel = (ms) => {
  const p = etParts(ms), now = etParts(Date.now());
  const h = +p.hour, m = p.minute, ap = h >= 12 ? 'PM' : 'AM', hh = ((h + 11) % 12) + 1;
  if (h === 23 && m === '59') {
    if (p.day === now.day) return 'midnight tonight';
    if (ms - Date.now() < 36 * HOUR) return 'midnight tomorrow';
    return `${DAY[p.weekday]} night`;
  }
  const t = m === '00' ? `${hh} ${ap}` : `${hh}:${m} ${ap}`;
  if (p.day === now.day) return `${t} ET today`;
  if (ms - Date.now() < 36 * HOUR) return `${t} ET tomorrow`;
  return `${DAY[p.weekday]} ${t} ET`;
};
const nextAt = (hour, minH = 3) => { let t = etAt(0, hour); if (t - Date.now() < minH * HOUR) t = etAt(1, hour); return t; };
const sundayNight = () => { const wd = etParts(Date.now()).weekday; const d = { Sun: 0, Mon: 6, Tue: 5, Wed: 4, Thu: 3, Fri: 2, Sat: 1 }[wd]; let t = etAt(d, 23, 59); if (t - Date.now() < 24 * HOUR) t = etAt(d + 7, 23, 59); return t; };
const friday4 = () => { const wd = etParts(Date.now()).weekday; const d = { Fri: 0, Sat: 6, Sun: 5, Mon: 4, Tue: 3, Wed: 2, Thu: 1 }[wd]; let t = etAt(d, 16); if (t - Date.now() < 24 * HOUR) t = etAt(d + 7, 16); return t; };

// ---------- numbers people say ----------
const STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8];
export function niceAbove(x) { const e = Math.floor(Math.log10(x)); for (let k = e; k <= e + 1; k++) for (const s of STEPS) { const v = s * 10 ** k; if (v >= x * 0.999) return v; } return 10 ** (e + 1); }
export function niceBelow(x) { const e = Math.floor(Math.log10(x)); for (let k = e; k >= e - 1; k--) for (const s of [...STEPS].reverse()) { const v = s * 10 ** k; if (v <= x * 1.001) return v; } return 10 ** (e - 1); }
export function niceNear(x) { const a = niceAbove(x), b = niceBelow(x); return a / x < x / b ? a : b; }
const roundHolders = (n) => { const step = n < 1000 ? 100 : n < 10000 ? 500 : n < 50000 ? 2500 : 10000; return Math.ceil(n / step) * step; };
// pick the target whose odds land closest to `want`
function pickTarget(cands, pf, want, lo = 0.12, hi = 0.75) {
  let best = null;
  for (const v of cands) { const p = pf(v); if (p < lo || p > hi) continue; if (!best || Math.abs(p - want) < Math.abs(best.p - want)) best = { v, p }; }
  return best;
}
// strikes with two significant figures ($450K, $1.9M) spaced about 5% apart, for closes, drops and ladders
export function grid(mc, lo, hi, pct = 0.05) {
  const raw = mc * pct, e = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((s) => s * e).find((s) => s >= raw * 0.7) || 10 * e;
  const dp = Math.max(0, -Math.floor(Math.log10(step)) + 1); // keep cents on small prices ($2.15, $0.315)
  const out = []; for (let v = Math.ceil((mc * lo) / step) * step; v <= mc * hi; v += step) if (v > 0) out.push(Number(v.toFixed(dp)));
  return out;
}
const ladder = (mc, upMax = 6, from = 1.05) => { const out = new Set(); let v = niceAbove(mc * from); for (let i = 0; i < 14 && v < mc * upMax; i++) { out.add(v); v = niceAbove(v * 1.01); } return [...out]; };
const ladderDown = (mc, lowMin = 0.2) => { const out = new Set(); let v = niceBelow(mc * 0.95); for (let i = 0; i < 12 && v > mc * lowMin; i++) { out.add(v); v = niceBelow(v * 0.99); } return [...out]; };

// ---------- templates ----------
// each returns a spec or null. spec: { kind, group?, question, detail, rule, endsAt, closesAt, p, params }
const HOLD_RULE = 'Counts once the market cap stays at or above the target for 10 straight minutes. A one-candle wick does not count.';
const T = {
  // curve tier
  grad: (c) => {
    if (c.stage !== 'curve' || c.progress == null) return null;
    const h = 1, endsAt = Date.now() + h * HOUR;
    return { kind: 'grad', question: `Graduates to PumpSwap in the next hour?`, detail: `Bonding curve is ${Math.round(c.progress * 100)}% full.`,
      rule: 'Yes if the pump.fun bonding curve completes and the coin migrates before the deadline. Read from the curve account on chain.',
      endsAt, closesAt: endsAt, p: pGraduate(c.progress, c.ch1, h), params: { h } };
  },
  curveTouch: (c) => {
    const h = 1, best = pickTarget(ladder(c.mc, 4, 1.2), (v) => pTouch('curve', h, v / c.mc), 0.35, 0.08, 0.75);
    if (!best) return null;
    const endsAt = Date.now() + h * HOUR;
    return { kind: 'touch', question: `Hits ${fmtUsd(best.v)} market cap in the next hour?`, detail: `Now ${fmtUsd(c.mc)}.`, rule: HOLD_RULE,
      endsAt, closesAt: endsAt, p: best.p, params: { target: best.v, h } };
  },
  devSell: (c) => {
    if (c.stage !== 'curve' || !c.creator || !(c.devHolds > 0)) return null;
    const endsAt = Date.now() + 6 * HOUR;
    return { kind: 'devsell', question: `Dev sells before it graduates?`, detail: `Dev wallet holds ${Math.round(c.devHolds).toLocaleString()} tokens.`,
      rule: 'Yes if the creator wallet\'s balance drops by 1% or more before the curve completes (or within 6 hours). No if it graduates first or the 6 hours pass.',
      endsAt, closesAt: endsAt, p: 0.38, params: { creator: c.creator, baseline: c.devHolds } };
  },
  up1h: (c, tier) => {
    const endsAt = Date.now() + HOUR;
    return { kind: 'updown', question: `Higher in 1 hour than right now?`, detail: `Starts at ${fmtUsd(c.mc)}.`,
      rule: 'Compares the 5-minute average market cap at the end with the 5-minute average at the start.',
      endsAt, closesAt: endsAt - 5 * MIN, p: pUp(tier, 1), params: { ref: c.mc, h: 1 } };
  },
  // fresh / runner
  touchToday: (c, tier) => {
    const endsAt = nextAt(23, 4) + 59 * MIN, h = (endsAt - Date.now()) / HOUR;
    const best = pickTarget(ladder(c.mc, 8), (v) => pTouch(tier, h, v / c.mc), 0.3);
    if (!best) return null;
    return { kind: 'touch', question: `Hits ${fmtUsd(best.v)} market cap by ${etLabel(endsAt)}?`, detail: `Now ${fmtUsd(c.mc)}, needs ${(best.v / c.mc).toFixed(1)}x.`, rule: HOLD_RULE,
      endsAt, closesAt: endsAt, p: best.p, params: { target: best.v, h } };
  },
  halve4h: (c, tier) => {
    const h = 4, endsAt = Date.now() + h * HOUR;
    const best = pickTarget(grid(c.mc, 0.4, 0.85), (v) => pDropTo(tier, h, v / c.mc), 0.22, 0.1, 0.5);
    if (!best) return null;
    const target = best.v, p = best.p;
    return { kind: 'drop', question: `Falls below ${fmtUsd(target)} in the next 4 hours?`, detail: `Now ${fmtUsd(c.mc)}. That is a ${Math.round((1 - target / c.mc) * 100)}% drop.`,
      rule: 'Counts once the market cap stays below the target for 10 straight minutes.', endsAt, closesAt: endsAt, p, params: { target, h } };
  },
  closeTonight: (c, tier) => {
    const endsAt = nextAt(20, 2), h = (endsAt - Date.now()) / HOUR;
    const best = pickTarget(grid(c.mc, 0.8, 1.4).filter((v) => v > c.mc * 1.02), (v) => pCloseAbove(tier, h, v / c.mc), 0.4, 0.15, 0.7);
    if (!best) return null;
    return { kind: 'close', question: `Above ${fmtUsd(best.v)} at ${etLabel(endsAt)}?`, detail: `Now ${fmtUsd(c.mc)}.`,
      rule: 'Settles on the average market cap over the last 10 minutes before the deadline, so one big buy at the end cannot decide it.',
      endsAt, closesAt: endsAt - 10 * MIN, p: best.p, params: { strike: best.v, h } };
  },
  holders: (c, tier, when) => {
    if (c.holders == null) return null;
    const endsAt = when === 'week' ? sundayNight() : nextAt(20, 12), h = (endsAt - Date.now()) / HOUR;
    const growth = { fresh: 0.35, runner: 0.15, established: 0.06 }[tier.key] || 0.2;
    const target = roundHolders(c.holders * (1 + growth * Math.min(3, Math.sqrt(h / 24))));
    return { kind: 'holders', question: `More than ${target.toLocaleString()} holders by ${etLabel(endsAt)}?`, detail: `Now ${c.holders.toLocaleString()} holders.`,
      rule: 'Holder count from GeckoTerminal at the deadline (wallets with a non-zero balance).', endsAt, closesAt: endsAt - 15 * MIN, p: 0.4, params: { target, h } };
  },
  touchWeek: (c, tier) => {
    const endsAt = sundayNight(), h = (endsAt - Date.now()) / HOUR;
    const best = pickTarget(ladder(c.mc, 10), (v) => pTouch(tier, Math.min(h, 24) * Math.sqrt(Math.max(1, h / 24)), v / c.mc), 0.3);
    if (!best) return null;
    return { kind: 'touch', question: `Hits ${fmtUsd(best.v)} market cap before Sunday night?`, detail: `Now ${fmtUsd(c.mc)}, needs ${(best.v / c.mc).toFixed(1)}x.`, rule: HOLD_RULE,
      endsAt, closesAt: endsAt, p: best.p, params: { target: best.v, h } };
  },
  dropWeek: (c, tier) => {
    const endsAt = sundayNight(), h = (endsAt - Date.now()) / HOUR;
    const best = pickTarget([...grid(c.mc, 0.3, 0.85), ...ladderDown(c.mc, 0.15)], (v) => pDropTo(tier, Math.min(h, 72), v / c.mc), 0.25);
    if (!best) return null;
    return { kind: 'drop', question: `Falls below ${fmtUsd(best.v)} before Sunday night?`, detail: `Now ${fmtUsd(c.mc)}.`,
      rule: 'Counts once the market cap stays below the target for 10 straight minutes.', endsAt, closesAt: endsAt, p: best.p, params: { target: best.v, h } };
  },
  upToday: (c, tier) => {
    const endsAt = nextAt(23, 3) + 59 * MIN, h = (endsAt - Date.now()) / HOUR;
    return { kind: 'updown', question: `Up by ${etLabel(endsAt)}?`, detail: `Starts at ${fmtUsd(c.mc)}.`,
      rule: 'Compares the 10-minute average market cap at the end with the 10-minute average at the start.',
      endsAt, closesAt: endsAt - 10 * MIN, p: pUp(tier, h), params: { ref: c.mc, h } };
  },
  // established / blue: a Friday ladder, like Kalshi's price ranges
  fridayLadder: (c, tier) => {
    const endsAt = friday4(), h = (endsAt - Date.now()) / HOUR;
    const cands = grid(c.mc, 0.5, 1.8);
    const picks = cands.map((v) => ({ v, p: pCloseAbove(tier, h, v / c.mc) })).filter((x) => x.p > 0.08 && x.p < 0.92);
    if (picks.length < 2) return null;
    // keep up to 5 rungs spread across the range
    // the 5 rungs closest to a coin flip, so the ladder brackets where it is now
    const rungs = [...picks].sort((a, b) => Math.abs(a.p - 0.5) - Math.abs(b.p - 0.5)).slice(0, 5).sort((a, b) => a.v - b.v);
    const group = `ladder:${c.mint}:${endsAt}`;
    return rungs.map((r) => ({ kind: 'close', group, groupTitle: `${c.symbol} market cap at ${etLabel(endsAt)}`, question: `Above ${fmtUsd(r.v)} at ${etLabel(endsAt)}?`, detail: `Now ${fmtUsd(c.mc)}.`,
      rule: 'Settles on the average market cap over the last 10 minutes before the deadline.', endsAt, closesAt: endsAt - 10 * MIN, p: r.p, params: { strike: r.v, h } }));
  },
  flip: (c, tier, rival) => {
    if (!rival) return null;
    const endsAt = sundayNight(), h = Math.min(96, (endsAt - Date.now()) / HOUR), ratio = rival.mc / c.mc;
    if (ratio < 1.05 || ratio > 3 || pFlip(tier, h, ratio) < 0.1) return null;
    return { kind: 'flip', question: `Flips $${rival.symbol} before Sunday night?`, detail: `${fmtUsd(c.mc)} vs ${fmtUsd(rival.mc)}. Needs to gain ${Math.round((ratio - 1) * 100)}% on it.`,
      rule: `Yes once ${c.symbol}'s market cap stays above ${rival.symbol}'s for 10 straight minutes.`, endsAt, closesAt: endsAt, p: pFlip(tier, h, ratio), params: { rival: rival.mint, rivalSymbol: rival.symbol, h } };
  },
};

// ---------- majors: price questions, settled from the Pyth price ----------
const PX_REF = "The price is the median of Pyth's price account on Solana, Coinbase, Kraken and OKX.";
const PX_HOLD = 'Counts once the price stays at or above the target for 10 straight minutes. A one-candle wick does not count. ' + PX_REF;
const PX_DROP = 'Counts once the price stays below the target for 10 straight minutes. ' + PX_REF;
const PX_CLOSE = 'Settles on the average price over the last 10 minutes before the deadline, so one big order at the end cannot decide it. ' + PX_REF;
const M = {
  ladder: (c) => {
    const mt = `major:${c.symbol}`, endsAt = friday4(), h = (endsAt - Date.now()) / HOUR;
    const picks = grid(c.price, 0.75, 1.3, 0.02).map((v) => ({ v, p: pCloseAbove(mt, h, v / c.price) })).filter((x) => x.p > 0.08 && x.p < 0.92);
    if (picks.length < 2) return null;
    const rungs = [...picks].sort((a, b) => Math.abs(a.p - 0.5) - Math.abs(b.p - 0.5)).slice(0, 5).sort((a, b) => a.v - b.v);
    const group = `ladder:${c.mint}:${endsAt}`;
    return rungs.map((r) => ({ kind: 'close', group, groupTitle: `${c.symbol} price at ${etLabel(endsAt)}`, question: `${c.symbol} above ${fmtPx(r.v)} at ${etLabel(endsAt)}?`, detail: `Now ${fmtPx(c.price)}.`,
      rule: PX_CLOSE, endsAt, closesAt: endsAt - 10 * MIN, p: r.p, params: { strike: r.v, h } }));
  },
  closeTonight: (c) => {
    const mt = `major:${c.symbol}`, endsAt = nextAt(20, 2), h = (endsAt - Date.now()) / HOUR;
    const best = pickTarget(grid(c.price, 0.97, 1.06, 0.005).filter((v) => v > c.price * 1.002), (v) => pCloseAbove(mt, h, v / c.price), 0.4, 0.15, 0.7);
    if (!best) return null;
    return { kind: 'close', question: `${c.symbol} above ${fmtPx(best.v)} at ${etLabel(endsAt)}?`, detail: `Now ${fmtPx(c.price)}.`, rule: PX_CLOSE,
      endsAt, closesAt: endsAt - 10 * MIN, p: best.p, params: { strike: best.v, h } };
  },
  upToday: (c) => {
    const endsAt = nextAt(23, 3) + 59 * MIN, h = (endsAt - Date.now()) / HOUR;
    return { kind: 'updown', question: `${c.symbol} up by ${etLabel(endsAt)}?`, detail: `Starts at ${fmtPx(c.price)}.`,
      rule: 'Compares the 10-minute average price at the end with the 10-minute average at the start. ' + PX_REF,
      endsAt, closesAt: endsAt - 10 * MIN, p: 0.5, params: { ref: c.price, h } };
  },
  touchWeek: (c) => {
    const mt = `major:${c.symbol}`, endsAt = sundayNight(), h = (endsAt - Date.now()) / HOUR;
    const best = pickTarget(grid(c.price, 1.02, 1.3, 0.01), (v) => pTouch(mt, h, v / c.price), 0.3);
    if (!best) return null;
    return { kind: 'touch', question: `${c.symbol} hits ${fmtPx(best.v)} before Sunday night?`, detail: `Now ${fmtPx(c.price)}, needs +${((best.v / c.price - 1) * 100).toFixed(1)}%.`, rule: PX_HOLD,
      endsAt, closesAt: endsAt, p: best.p, params: { target: best.v, h } };
  },
  dropWeek: (c) => {
    const mt = `major:${c.symbol}`, endsAt = sundayNight(), h = (endsAt - Date.now()) / HOUR;
    const best = pickTarget(grid(c.price, 0.7, 0.98, 0.01), (v) => pDropTo(mt, h, v / c.price), 0.3);
    if (!best) return null;
    return { kind: 'drop', question: `${c.symbol} falls below ${fmtPx(best.v)} before Sunday night?`, detail: `Now ${fmtPx(c.price)}. That is a ${((1 - best.v / c.price) * 100).toFixed(1)}% drop.`, rule: PX_DROP,
      endsAt, closesAt: endsAt, p: best.p, params: { target: best.v, h } };
  },
  dropToday: (c) => {
    const mt = `major:${c.symbol}`, endsAt = nextAt(23, 4) + 59 * MIN, h = (endsAt - Date.now()) / HOUR;
    const best = pickTarget(grid(c.price, 0.85, 0.995, 0.005), (v) => pDropTo(mt, h, v / c.price), 0.25, 0.1, 0.5);
    if (!best) return null;
    return { kind: 'drop', slot: 'dropToday', question: `${c.symbol} falls below ${fmtPx(best.v)} by ${etLabel(endsAt)}?`, detail: `Now ${fmtPx(c.price)}. That is a ${((1 - best.v / c.price) * 100).toFixed(1)}% drop.`, rule: PX_DROP,
      endsAt, closesAt: endsAt, p: best.p, params: { target: best.v, h } };
  },
};

const PLAN = {
  major: (c) => (c.price > 0 ? [M.ladder(c), M.closeTonight(c), M.upToday(c), M.touchWeek(c), M.dropWeek(c), M.dropToday(c)] : []),
  curve: (c, t) => [T.grad(c), T.curveTouch(c), T.devSell(c), T.up1h(c, 'curve')],
  fresh: (c, t) => [T.touchToday(c, 'fresh'), T.closeTonight(c, 'fresh'), T.halve4h(c, 'fresh'), T.up1h(c, 'fresh'), T.holders(c, t, 'day')],
  runner: (c, t, rival) => [T.touchWeek(c, 'runner'), T.closeTonight(c, 'runner'), T.dropWeek(c, 'runner'), T.upToday(c, 'runner'), T.holders(c, t, 'week'), T.flip(c, 'runner', rival)],
  established: (c, t, rival) => [T.fridayLadder(c, 'established'), T.upToday(c, 'established'), T.dropWeek(c, 'established'), T.flip(c, 'established', rival), T.holders(c, t, 'week')],
  blue: (c, t, rival) => [T.fridayLadder(c, 'blue'), T.upToday(c, 'blue'), T.dropWeek(c, 'blue'), T.flip(c, 'blue', rival)],
};

// the next-bigger coin in the same tier that we also track
function rivalFor(c, tier) {
  return Object.values(db.coins).filter((x) => x.eligible && x.mint !== c.mint && x.tier === tier.key && x.mc > c.mc * 1.05 && x.mc < c.mc * 3).sort((a, b) => a.mc - b.mc)[0] || null;
}

// create any missing markets for an eligible coin (one live market per kind/group at a time)
export function openMarketsFor(c) {
  const tier = tierOf(c); if (!tier) return [];
  const live = Object.values(db.markets).filter((m) => m.mint === c.mint && (m.status === 'open' || m.status === 'closed'));
  const liveGroups = new Set(live.map((m) => m.group).filter(Boolean));
  const liveKinds = new Set(live.filter((m) => !m.group).map((m) => m.slot || m.kind)); // slot lets one coin have two markets of the same kind
  const specs = PLAN[tier.key](c, tier, rivalFor(c, tier)).flat().filter(Boolean);
  const made = [];
  for (const s of specs) {
    if (s.group ? liveGroups.has(s.group) : liveKinds.has(s.slot || s.kind)) continue;
    const cap = marketCap(c, tier, s.kind);
    const id = crypto.randomBytes(5).toString('hex');
    const m = {
      id, mint: c.mint, symbol: c.symbol, tier: tier.key, ...s, p0: s.p,
      amm: seed(s.p, Math.max(40, cap / 2)), cap, oi: { yes: 0, no: 0 }, volume: 0, trades: 0,
      createdAt: Date.now(), status: 'open', result: null, mcAtOpen: c.mc, yesMint: null, noMint: null,
    };
    delete m.p;
    db.markets[id] = m; made.push(m);
    if (!s.group) liveKinds.add(s.slot || s.kind);
  }
  if (made.length) save('markets');
  return made;
}

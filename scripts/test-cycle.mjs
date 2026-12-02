// Offline end-to-end: open markets, paper-trade, fake price history, settle every kind, collect. Prints PASS/FAIL.
import os from 'node:os';
import path from 'node:path';
process.env.DATA_DIR = path.join(os.tmpdir(), 'calledit-test-' + Date.now());
process.env.HOUSE_KEY = ''; process.env.TICK_MS = '20000';
const { db } = await import('../server/store.js');
const { openMarketsFor } = await import('../server/markets.js');
const { eligibility } = await import('../server/tiers.js');
const { paperTrade, redeem, quote, paperBalance } = await import('../server/trade.js');
const { checkMarket } = await import('../server/engine.js');
const { priceYes } = await import('../server/amm.js');
let fails = 0; const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };
const now = Date.now(), W = 'Test111111111111111111111111111111111111111';

const c = { mint: 'Fresh1111111111111111111111111111111111pump', symbol: 'MOCHI', stage: 'dex', mc: 420000, liq: 58000, ch1: 12, holders: 1400, top10: 22, vol24: 900000, createdAt: now - 5 * 36e5, authOk: true };
const e = eligibility(c); Object.assign(c, { eligible: e.ok, tier: e.tier.key, tracked: true }); db.coins[c.mint] = c;
ok(e.ok && e.tier.key === 'fresh', 'fresh coin passes listing rules');
const thin = { ...c, mint: 'Thin', liq: 5000 }; ok(!eligibility(thin).ok, 'thin coin ($5K liquidity) is refused');
const whale = { ...c, mint: 'Whale', top10: 61 }; ok(!eligibility(whale).ok, 'coin with top 10 at 61% is refused');

const ms = openMarketsFor(c);
ok(ms.length >= 4, `opened ${ms.length} markets`);
ok(openMarketsFor(c).length === 0, 'no duplicates on a second pass');
const touch = ms.find((m) => m.kind === 'touch'), drop = ms.find((m) => m.kind === 'drop'), close = ms.find((m) => m.kind === 'close'), up = ms.find((m) => m.kind === 'updown');

// pricing + caps
const p0 = priceYes(touch.amm);
const r = paperTrade(touch, W, 'yes', 'buy', 50);
ok(priceYes(touch.amm) > p0, `buying YES moves odds up (${(p0 * 100).toFixed(1)}% -> ${(priceYes(touch.amm) * 100).toFixed(1)}%)`);
ok(Math.abs(r.balance - 950) < 1e-6, 'paper balance debited $50');
const q = quote(touch, 'yes', 'sell', r.trade.shares);
ok(q.usd < 50 && q.usd > 45, `instant round trip loses only fee + spread ($${q.usd.toFixed(2)} back)`);
let capped = false; try { paperTrade(touch, W, 'yes', 'buy', touch.cap * 2); } catch (x) { capped = /cap|at most|only takes/i.test(x.message); console.log('   refused with:', x.message); }
ok(capped, 'a trade over the market or wallet cap is refused');

// settle: touch needs 10 minutes held, a wick does not count
db.history[c.mint] = [];
for (let t = now - 30 * 6e4; t <= now; t += 20e3) db.history[c.mint].push([t, c.mc]);
db.history[c.mint].push([now, touch.params.target * 1.1]); // one wick
await checkMarket(touch); ok(touch.status === 'open', 'one-candle wick above target does NOT settle');
db.history[c.mint] = [];
for (let t = now - 12 * 6e4; t <= now; t += 20e3) db.history[c.mint].push([t, touch.params.target * 1.02]);
await checkMarket(touch); ok(touch.status === 'settled' && touch.result === 'yes', 'holding above target 10+ minutes settles YES');

// drop never triggered, deadline passes -> NO
drop.endsAt = drop.closesAt = now - 1000; await checkMarket(drop); ok(drop.result === 'no', 'drop market with no drop settles NO at deadline');
// close: 10-minute average vs strike
close.endsAt = close.closesAt = now; db.history[c.mint] = [];
for (let t = now - 9 * 6e4; t <= now; t += 20e3) db.history[c.mint].push([t, close.params.strike * 0.97]);
db.history[c.mint].push([now, close.params.strike * 1.5]); // last-second pump
await checkMarket(close); ok(close.result === 'no', 'last-second pump does not flip a closing-price market (10-min average)');
// up/down
up.createdAt = now - 70 * 6e4; up.endsAt = up.closesAt = now; db.history[c.mint] = [];
for (let t = up.createdAt; t <= now; t += 60e3) db.history[c.mint].push([t, c.mc * (1 + (t - up.createdAt) / 36e5 * 0.1)]);
await checkMarket(up); ok(up.result === 'yes', 'up/down settles YES when the end average beats the start average');

// collect
const before = paperBalance(W); const rd = await redeem(touch, W);
ok(rd.paid > 0 && paperBalance(W) > before, `winner collects $${rd.paid.toFixed(2)}`);
let twice = false; try { await redeem(touch, W); } catch { twice = true; } ok(twice, 'cannot collect twice');

// migrated coins only: a coin still on the pump.fun curve is never listed
const cv = { mint: 'Curve111111111111111111111111111111111pump', symbol: 'GRIND', stage: 'curve', mc: 38000, liq: 9000, progress: 0.72, ch1: 45, holders: 210, creator: 'Dev1', devHolds: 24e6, solToGrad: 22, solPrice: 140, vol1: 18000, createdAt: now - 50 * 6e4, authOk: true };
const ce = eligibility(cv);
ok(!ce.ok && !ce.tier && ce.checks[0].label.includes('Migrated'), 'coin still on the pump.fun curve is not listed');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);

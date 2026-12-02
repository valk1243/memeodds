// Print the markets each tier would open for a typical coin (no network). Run: node scripts/preview-markets.mjs
import os from 'node:os';
import path from 'node:path';
process.env.DATA_DIR = path.join(os.tmpdir(), 'calledit-preview-' + Date.now());
const { db } = await import('../server/store.js');
const { openMarketsFor } = await import('../server/markets.js');
const { priceYes } = await import('../server/amm.js');
const now = Date.now();
const coins = [
  { mint: 'Curve1111111111111111111111111111111111pump', symbol: 'GRIND', stage: 'curve', mc: 38000, liq: 9000, progress: 0.72, ch1: 45, holders: 210, creator: 'Dev11111111111111111111111111111111111111111', devHolds: 24_000_000, solToGrad: 22, solPrice: 140, vol1: 18000, createdAt: now - 50 * 6e4 },
  { mint: 'Fresh1111111111111111111111111111111111pump', symbol: 'MOCHI', stage: 'dex', mc: 420000, liq: 58000, ch1: 12, holders: 1400, top10: 22, vol24: 900000, createdAt: now - 5 * 36e5 },
  { mint: 'Runner111111111111111111111111111111111pump', symbol: 'TROLLY', stage: 'dex', mc: 3.6e6, liq: 310000, ch1: -4, holders: 6200, top10: 18, vol24: 2.4e6, createdAt: now - 4 * 864e5 },
  { mint: 'Runner222222222222222222222222222222222pump', symbol: 'BIGGER', stage: 'dex', mc: 5.1e6, liq: 400000, ch1: 2, holders: 9000, top10: 17, vol24: 3e6, createdAt: now - 9 * 864e5 },
  { mint: 'Estab1111111111111111111111111111111111pump', symbol: 'POPC', stage: 'dex', mc: 27e6, liq: 2.3e6, ch1: 1, holders: 61000, top10: 12, vol24: 6e6, createdAt: now - 400 * 864e5 },
  { mint: 'Blue11111111111111111111111111111111111pump', symbol: 'BONKY', stage: 'dex', mc: 1.87e8, liq: 9e6, ch1: 0.4, holders: 900000, top10: 30, vol24: 4e7, createdAt: now - 900 * 864e5 },
];
const { eligibility } = await import('../server/tiers.js');
for (const c of coins) { const e = eligibility(c); Object.assign(c, { eligible: e.ok, tier: e.tier?.key, tracked: true }); db.coins[c.mint] = c; }
for (const c of coins) {
  const e = eligibility(c);
  console.log(`\n$${c.symbol}  mc $${(c.mc / 1e3).toFixed(0)}K  tier=${e.tier?.key}  eligible=${e.ok}${e.ok ? '' : '  missing: ' + e.checks.filter((x) => !x.ok).map((x) => x.label).join(', ')}`);
  for (const m of openMarketsFor(c)) console.log(`  ${(priceYes(m.amm) * 100).toFixed(0).padStart(3)}%  cap $${String(m.cap).padEnd(6)} ${m.question}${m.group ? '   [' + m.groupTitle + ']' : ''}`);
}

// Coin tiers, listing requirements and bet caps. Numbers come from studying ~600 live Solana memecoin pools
// (research/stats.json): how liquid each size usually is, how fast it moves, how often it hits multiples.
//
// The one rule behind every cap: pushing a coin to win a market must cost more than the market can pay.
// Thin coins get small caps, short "holds for 10 minutes" rules, and no questions that one wallet can force.

// Migrated coins only: anything still on the pump.fun bonding curve is not listed.
export const TIERS = [
  {
    key: 'fresh', name: 'Just migrated', blurb: 'Off the curve, under $1M. Today questions.',
    test: (c) => c.stage === 'dex' && c.mc < 1e6,
    // live sample: liquidity p25 $9K / p50 $15K, holders p10 ~500, top holders p90 30%, organic p25 47
    req: { liq: 12000, ageMin: 30, holders: 500, top10: 35, volume24: 60000, organic: 35 },
    capUsd: 2000, capLiq: 0.02,
  },
  {
    key: 'runner', name: 'Runners', blurb: '$1M to $10M. Today and this-week questions.',
    test: (c) => c.stage === 'dex' && c.mc >= 1e6 && c.mc < 1e7,
    // live sample: liquidity p10 $48K / p25 $109K, holders p10 3.2K, volume p25 $55K, organic p25 57
    req: { liq: 50000, ageMin: 360, holders: 2000, top10: 35, volume24: 75000, organic: 40 },
    capUsd: 10000, capLiq: 0.03,
  },
  {
    key: 'established', name: 'Established', blurb: '$10M to $100M. Daily and weekly ranges.',
    test: (c) => c.stage === 'dex' && c.mc >= 1e7 && c.mc < 1e8,
    // live sample: liquidity p10 $590K, holders p10 18K, top holders p50 34% / p75 48% (exchange wallets count), volume p25 $177K
    req: { liq: 400000, ageMin: 3 * 1440, holders: 10000, top10: 50, volume24: 150000, organic: 45 },
    capUsd: 50000, capLiq: 0.03,
  },
  {
    key: 'blue', name: 'Blue chips', blurb: '$100M and up. Price ladders, like Kalshi.',
    test: (c) => c.stage === 'dex' && c.mc >= 1e8,
    // live sample: liquidity p10 $1.4M, holders p10 44K, volume p10 $267K, organic p10 70
    req: { liq: 1000000, ageMin: 30 * 1440, holders: 25000, top10: 60, volume24: 250000, organic: 55 },
    capUsd: 200000, capLiq: 0.03,
  },
  {
    key: 'major', name: 'Majors', blurb: 'Bitcoin, Ethereum, Solana and other top coins. Price questions, settled from Pyth on Solana plus three exchanges.',
    test: (c) => !!c.major,
    req: { ageMin: 0, holders: 0 },
    // deepest markets in crypto: caps are set by the house, not by the coin's liquidity
    capUsd: 25000, capLiq: 1,
  },
];
export const tierOf = (c) => TIERS.find((t) => t.test(c)) || null;

const fmtUsd = (n) => n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}K` : `$${Math.round(n)}`;

// returns { ok, tier, checks: [{ label, need, have, ok }] }
export function eligibility(c) {
  const tier = tierOf(c);
  if (!tier && c.stage === 'curve') return { ok: false, tier: null, checks: [{ label: 'Migrated off the pump.fun curve', need: 'migrated', have: c.progress != null ? `curve ${Math.round(c.progress * 100)}% full` : 'still on curve', ok: false }] };
  if (!tier) return { ok: false, tier: null, checks: [{ label: 'Trades against SOL or USDC', need: 'yes', have: 'no', ok: false }] };
  const r = tier.req, checks = [];
  const ageMin = c.createdAt ? (Date.now() - c.createdAt) / 60e3 : null;
  checks.push({ label: 'Mint and freeze authority revoked', need: 'revoked', have: c.authOk === false ? 'not revoked' : c.authOk ? 'revoked' : 'unknown', ok: c.authOk !== false });
  if (r.progress != null) checks.push({ label: 'Bonding curve progress', need: `${Math.round(r.progress * 100)}%+`, have: c.progress != null ? `${Math.round(c.progress * 100)}%` : 'unknown', ok: (c.progress || 0) >= r.progress });
  if (r.liq != null) checks.push({ label: 'Liquidity', need: `${fmtUsd(r.liq)}+`, have: fmtUsd(c.liq || 0), ok: (c.liq || 0) >= r.liq });
  checks.push({ label: 'Age', need: r.ageMin >= 1440 ? `${r.ageMin / 1440} days+` : r.ageMin >= 60 ? `${r.ageMin / 60} hours+` : `${r.ageMin} min+`, have: ageMin == null ? 'unknown' : ageMin >= 1440 ? `${(ageMin / 1440).toFixed(1)} days` : ageMin >= 60 ? `${(ageMin / 60).toFixed(1)} hours` : `${Math.round(ageMin)} min`, ok: ageMin != null && ageMin >= r.ageMin });
  checks.push({ label: 'Holders', need: `${r.holders.toLocaleString()}+`, have: c.holders != null ? c.holders.toLocaleString() : 'unknown', ok: c.holders != null && c.holders >= r.holders });
  if (r.top10 != null) checks.push({ label: 'Top 10 wallets hold', need: `under ${r.top10}%`, have: c.top10 != null ? `${c.top10.toFixed(1)}%` : 'unknown', ok: c.top10 == null || c.top10 < r.top10 });
  if (r.volume24 != null) checks.push({ label: '24h volume', need: `${fmtUsd(r.volume24)}+`, have: fmtUsd(c.vol24 || 0), ok: (c.vol24 || 0) >= r.volume24 });
  if (r.organic != null) checks.push({ label: 'Organic trading score (Jupiter)', need: `${r.organic}+`, have: c.organic != null ? String(Math.round(c.organic)) : 'unknown', ok: c.organic == null || c.organic >= r.organic });
  if (r.volume1h != null) checks.push({ label: '1h volume', need: `${fmtUsd(r.volume1h)}+`, have: fmtUsd(c.vol1 || 0), ok: (c.vol1 || 0) >= r.volume1h });
  return { ok: checks.every((x) => x.ok), tier, checks };
}

// most a single market can pay out in total (both sides), so moving the coin costs more than winning
export function marketCap(c, tier, kind) {
  const liqBased = (c.liq || 0) * tier.capLiq * (kind === 'grad' ? 0.5 : 1);
  let cap = Math.min(tier.capUsd, liqBased);
  if (kind === 'grad' && c.solToGrad != null && c.solPrice) cap = Math.min(cap, c.solToGrad * c.solPrice * 0.05);
  // round down to two significant figures ($166,570 -> $160,000)
  const e = 10 ** Math.max(1, Math.floor(Math.log10(Math.max(1, cap))) - 1);
  return Math.max(50, Math.floor(cap / e) * e);
}
// prices the way people say them: $59,750 / $3,250 / $142.50 / $2.15 / $0.3150
const fmtPx = (v) => v >= 1000 ? `$${Math.round(v).toLocaleString('en-US')}` : v >= 100 ? `$${v.toFixed(v % 1 ? 2 : 0)}` : v >= 1 ? `$${v.toFixed(2)}` : `$${v.toFixed(4)}`;
export { fmtUsd, fmtPx };

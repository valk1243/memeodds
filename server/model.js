// Fair odds from real data. research/stats.json holds, per tier, how often coins actually hit 1.1x-5x within
// 1/4/12/24 hours, how often they halve, how often they are higher after N hours, and typical hourly volatility.
// Markets open at these odds; trading moves them from there.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';

const TIER_INDEX = { curve: 0, fresh: 1, runner: 2, established: 3, blue: 4, major: 5 };
// majors: typical hourly volatility per coin (BTC moves about half a percent an hour, smaller alts about 1%+)
const MAJOR_SD = { BTC: 0.0055, ETH: 0.0075, SOL: 0.009, XRP: 0.009, BNB: 0.006, DOGE: 0.0105, HYPE: 0.012, SUI: 0.012, LINK: 0.01, AVAX: 0.011 };
let stats = null;
try { stats = JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'model.json'), 'utf8')); } catch { /* defaults below */ }
// fallback if the study file is missing (rough memecoin numbers)
const DEF = [
  { sd: 0.16, up: { 1: 0.44, 4: 0.40, 12: 0.36, 24: 0.33 }, halve: { 1: 0.06, 4: 0.16, 12: 0.27, 24: 0.35 } },
  // hourly sd from the Jupiter cross-section: median |1h move| 8% / 1.9% / 1.6% / 1.2% (sd ~ median / 0.67, fat tails added)
  { sd: 0.11, up: { 1: 0.46, 4: 0.43, 12: 0.40, 24: 0.38 }, halve: { 1: 0.02, 4: 0.07, 12: 0.14, 24: 0.20 } },
  { sd: 0.035, up: { 1: 0.48, 4: 0.46, 12: 0.45, 24: 0.44 }, halve: { 1: 0.003, 4: 0.012, 12: 0.03, 24: 0.05 } },
  { sd: 0.025, up: { 1: 0.49, 4: 0.48, 12: 0.47, 24: 0.47 }, halve: { 1: 0.001, 4: 0.003, 12: 0.008, 24: 0.015 } },
  { sd: 0.017, up: { 1: 0.5, 4: 0.49, 12: 0.49, 24: 0.48 }, halve: { 1: 0, 4: 0.001, 12: 0.002, 24: 0.004 } },
  { sd: 0.008, up: { 1: 0.5, 4: 0.5, 12: 0.5, 24: 0.5 }, halve: { 1: 0, 4: 0, 12: 0, 24: 0 }, major: true },
];
// tier is a tier key, or 'major:BTC' for a major with its own volatility
const T = (tier) => {
  const [key, sym] = String(tier).split(':');
  const i = TIER_INDEX[key] ?? 1, s = key === 'major' ? null : stats?.tiers?.[i];
  const d = DEF[i];
  return {
    major: !!d.major,
    sd: (d.major && MAJOR_SD[sym]) || s?.hourlySd || d.sd,
    up: s?.up && s.up[1] != null ? s.up : d.up,
    halve: s?.halve && s.halve[1] != null ? s.halve : d.halve,
    hit: s?.hit || null,
    hold: s?.touchThenHold ?? 0.6,
  };
};

// standard normal
const erf = (x) => { const s = Math.sign(x); x = Math.abs(x); const t = 1 / (1 + 0.3275911 * x); const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return s * y; };
export const Phi = (x) => 0.5 * (1 + erf(x / Math.SQRT2));
const PhiInv = (p) => { let lo = -8, hi = 8; for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (Phi(m) < p) lo = m; else hi = m; } return (lo + hi) / 2; };
const HS = [1, 4, 12, 24];
const interpH = (table, h) => {
  if (h <= 1) return table[1] * Math.max(0.15, h); // shorter than an hour: scale down
  for (let i = 0; i < HS.length - 1; i++) if (h <= HS[i + 1]) { const a = HS[i], b = HS[i + 1], w = (h - a) / (b - a); return table[a] * (1 - w) + table[b] * w; }
  // past 24h: grow like sqrt(time) on the z-score
  const p24 = Math.min(0.999, Math.max(0.001, table[24]));
  return Math.min(0.97, Phi(PhiInv(p24) + 0.35 * Math.log(h / 24)));
};

// drift per hour implied by how often coins in this tier are higher after 24h (memecoins bleed)
const drift = (t) => PhiInv(Math.min(0.99, Math.max(0.01, t.up[24]))) * t.sd / Math.sqrt(24);

// P(market cap closes above k * now at a time h hours away)
export function pCloseAbove(tier, h, k) {
  const t = T(tier); const s = t.sd * Math.sqrt(Math.max(0.1, h));
  return 1 - Phi((Math.log(k) - drift(t) * h) / s);
}
// P(touches k * now within h hours) and then holds for 10 minutes
export function pTouch(tier, h, k) {
  const t = T(tier);
  let p;
  if (t.hit) {
    const ks = Object.keys(t.hit[1]).map(Number).sort((a, b) => a - b);
    const row = (kk) => interpH(Object.fromEntries(HS.map((hh) => [hh, t.hit[hh]?.[kk] ?? 0])), h);
    if (k <= ks[0]) p = row(ks[0]);
    else if (k >= ks[ks.length - 1]) { const last = ks[ks.length - 1]; p = row(last) * Math.pow(last / k, 1.6); }
    else { let i = 0; while (ks[i + 1] < k) i++; const a = ks[i], b = ks[i + 1], w = Math.log(k / a) / Math.log(b / a); p = Math.exp(Math.log(Math.max(1e-4, row(a))) * (1 - w) + Math.log(Math.max(1e-4, row(b))) * w); }
  } else {
    // reflection principle on a driftless walk
    p = 2 * (1 - Phi(Math.log(k) / (t.sd * Math.sqrt(h))));
  }
  return Math.min(0.95, p * (0.55 + 0.45 * t.hold));
}
// P(drops to half within h hours) and stays there 10 minutes
export const pHalve = (tier, h) => Math.min(0.9, interpH(T(tier).halve, h) * 0.9);
// P(drops to frac * now within h hours), from the same walk, anchored to the halving rate
export function pDropTo(tier, h, frac) {
  const t = T(tier);
  if (t.major) return Math.min(0.95, 2 * (1 - Phi(Math.log(1 / frac) / (t.sd * Math.sqrt(Math.max(0.1, h)))))) * 0.9; // reflection, minus 10-minute hold
  const ph = pHalve(tier, h);
  const zHalf = PhiInv(Math.max(1e-4, 1 - ph / 2)); const scale = Math.log(2) / Math.max(0.05, zHalf);
  return Math.min(0.95, 2 * (1 - Phi(Math.log(1 / frac) / scale)));
}
export function pUp(tier, h) {
  const up = T(tier).up;
  const p = h >= 1 ? interpH(up, h) : 0.5 - (0.5 - up[1]) * h;
  return Math.min(0.7, Math.max(0.3, p));
}
// P(coin A's market cap reaches coin B's within h hours) when B is ratio x larger
export function pFlip(tier, h, ratio) {
  const t = T(tier); const s = t.sd * Math.sqrt(h); // two coins with ~0.5 correlation: relative vol is about one coin's vol
  return Math.min(0.9, 2 * (1 - Phi(Math.log(ratio) / s)) * 0.85);
}
// pump.fun graduation inside h hours, from curve progress and the last hour's move
export function pGraduate(progress, ch1, h) {
  const x = -5.2 + 6.5 * progress + 0.012 * Math.max(-50, Math.min(150, ch1)) + 0.9 * Math.log(Math.max(0.25, h));
  return Math.min(0.9, Math.max(0.03, 1 / (1 + Math.exp(-x))));
}
export const modelInfo = () => ({ fromStudy: !!stats, sample: stats?.sample || null, tiers: Object.keys(TIER_INDEX).map((k) => ({ tier: k, hourlySd: T(k).sd, up24: T(k).up[24], halve24: T(k).halve[24] })) });

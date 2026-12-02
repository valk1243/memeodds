// MEMEODDS state as JSON files in DATA_DIR. Writes are debounced and atomic.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

fs.mkdirSync(DATA_DIR, { recursive: true });
const files = {
  coins: {},     // mint -> { mint, symbol, name, image, tier, stage, mc, liq, ..., checkedAt, eligible, why[] }
  markets: {},   // id -> market (see markets.js)
  trades: [],    // newest first
  positions: {}, // wallet -> { marketId: { yes, no, cost } }  (mirror of on-chain balances for fast reads)
  history: {},   // mint -> [[t, mc], ...] last 24h at TICK resolution, for settling "holds for 10 minutes"
  faucet: {},    // wallet -> last claim time
  humans: {},    // wallet -> { at, nullifier }
  totals: { volume: 0, fees: 0, trades: 0, settled: 0, paid: 0 },
  perps: { positions: {}, closed: [], feed: [], funding: {}, marks: {}, insurance: 0, volume: 0, fees: 0, liquidations: 0 }, // see perps.js
};
const state = {};
for (const [k, d] of Object.entries(files)) {
  const f = path.join(DATA_DIR, `${k}.json`);
  try { state[k] = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { state[k] = structuredClone(d); }
  if (k === 'totals') state[k] = { ...structuredClone(d), ...state[k] };
}
const timers = {};
export function save(k) { clearTimeout(timers[k]); timers[k] = setTimeout(() => flush(k), 500); }
function flush(k) { const f = path.join(DATA_DIR, `${k}.json`); fs.writeFileSync(f + '.tmp', JSON.stringify(state[k])); fs.renameSync(f + '.tmp', f); }
export function flushAll() { for (const k of Object.keys(files)) { clearTimeout(timers[k]); try { flush(k); } catch { /* */ } } }
export const db = state;

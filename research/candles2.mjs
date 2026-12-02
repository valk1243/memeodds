// Lean candle pull: reuse pools.json, hourly candles for the picks (+ 5-minute for 3 per tier), saved as it goes.
import fs from 'node:fs';
const G = 'https://api.geckoterminal.com/api/v2';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let gap = 2500;
async function get(url) {
  for (let i = 0; i < 6; i++) {
    const r = await fetch(url, { headers: { accept: 'application/json' } }).catch(() => null);
    if (r && r.status === 429) { gap = Math.min(8000, gap + 1000); await sleep(20000 + i * 10000); continue; }
    if (!r || !r.ok) { await sleep(3000); continue; }
    await sleep(gap); gap = Math.max(2200, gap - 200);
    return r.json();
  }
  return null;
}
const pools = JSON.parse(fs.readFileSync('pools.json'));
const out = fs.existsSync('candles.json') ? JSON.parse(fs.readFileSync('candles.json')) : {};
const holders = fs.existsSync('holders.json') ? JSON.parse(fs.readFileSync('holders.json')) : {};
const tiers = [[0, 1e5], [1e5, 1e6], [1e6, 1e7], [1e7, 1e8], [1e8, 1e12]];
const all = pools.filter((p) => p.mc > 0 && p.liq > 2000);
const pick = [];
for (const [lo, hi] of tiers) {
  const t = all.filter((p) => p.mc >= lo && p.mc < hi).sort((a, b) => b.vol24 - a.vol24);
  const old = t.filter((p) => Date.now() - Date.parse(p.created) > 3 * 864e5).slice(0, 10);
  const young = t.filter((p) => Date.now() - Date.parse(p.created) <= 3 * 864e5).slice(0, 6);
  pick.push(...[...old, ...young].map((p, i) => ({ ...p, five: i < 3 || (lo === 0 && i < 6) })));
}
let n = 0;
for (const p of pick) {
  n++;
  if (out[p.base]?.hour?.length) continue;
  const h = await get(`${G}/networks/solana/pools/${p.pool}/ohlcv/hour?aggregate=1&limit=168&currency=usd`);
  const m = p.five ? await get(`${G}/networks/solana/pools/${p.pool}/ohlcv/minute?aggregate=5&limit=288&currency=usd`) : null;
  out[p.base] = { hour: h?.data?.attributes?.ohlcv_list || [], m5: m?.data?.attributes?.ohlcv_list || [] };
  if (holders[p.base] == null) { const i = await get(`${G}/networks/solana/tokens/${p.base}/info`); holders[p.base] = i?.data?.attributes?.holders?.count ?? null; }
  fs.writeFileSync('candles.json', JSON.stringify(out)); fs.writeFileSync('holders.json', JSON.stringify(holders));
  console.log(`${n}/${pick.length} ${p.name} hours=${out[p.base].hour.length} m5=${out[p.base].m5.length} holders=${holders[p.base]}`);
}
console.log('done');

// Pull a broad sample of Solana memecoin pools from GeckoTerminal, then hourly candles for a subset,
// to learn how coins at different market caps actually move.
import fs from 'node:fs';
const G = 'https://api.geckoterminal.com/api/v2';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(url, { headers: { accept: 'application/json' } });
    if (r.status === 429) { await sleep(15000); continue; }
    if (!r.ok) { console.warn(r.status, url); return null; }
    await sleep(2300);
    return r.json();
  }
  return null;
}
const SKIP = new Set(['So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
const pools = new Map();
function add(list, src) {
  for (const p of list?.data || []) {
    const a = p.attributes, base = p.relationships?.base_token?.data?.id?.replace('solana_', '');
    const quote = p.relationships?.quote_token?.data?.id?.replace('solana_', '');
    if (!base || SKIP.has(base)) continue;
    if (!SKIP.has(quote)) continue; // only memecoin vs SOL/USDC
    const mc = Number(a.market_cap_usd || a.fdv_usd || 0);
    const prev = pools.get(base);
    const row = { base, pool: a.address, name: a.name, dex: p.relationships?.dex?.data?.id, mc, fdv: Number(a.fdv_usd || 0), liq: Number(a.reserve_in_usd || 0),
      vol24: Number(a.volume_usd?.h24 || 0), vol1: Number(a.volume_usd?.h1 || 0), ch: a.price_change_percentage, tx24: a.transactions?.h24, created: a.pool_created_at, src };
    if (!prev || row.liq > prev.liq) pools.set(base, row);
  }
}
const lists = [];
for (let pg = 1; pg <= 10; pg++) lists.push([`${G}/networks/solana/trending_pools?page=${pg}&duration=24h`, 'trending24']);
for (let pg = 1; pg <= 5; pg++) lists.push([`${G}/networks/solana/trending_pools?page=${pg}&duration=1h`, 'trending1']);
for (let pg = 1; pg <= 10; pg++) lists.push([`${G}/networks/solana/pools?page=${pg}&sort=h24_volume_usd_desc`, 'volume']);
for (let pg = 1; pg <= 10; pg++) lists.push([`${G}/networks/solana/new_pools?page=${pg}`, 'new']);
for (const dex of ['pumpswap', 'pump-fun', 'meteora-dbc', 'raydium-launchlab']) for (let pg = 1; pg <= 5; pg++) lists.push([`${G}/networks/solana/dexes/${dex}/pools?page=${pg}&sort=h24_volume_usd_desc`, dex]);
for (const [u, s] of lists) { add(await get(u), s); process.stdout.write(`\r${pools.size} pools`); }
console.log();
fs.writeFileSync('pools.json', JSON.stringify([...pools.values()], null, 1));

// candles: sample up to 14 per tier, older than 3 days so there is history
const tiers = [[0, 1e5], [1e5, 1e6], [1e6, 1e7], [1e7, 1e8], [1e8, 1e12]];
const all = [...pools.values()].filter((p) => p.mc > 0 && p.liq > 2000);
const pick = [];
for (const [lo, hi] of tiers) {
  const t = all.filter((p) => p.mc >= lo && p.mc < hi).sort((a, b) => b.vol24 - a.vol24);
  const old = t.filter((p) => Date.now() - Date.parse(p.created) > 3 * 864e5).slice(0, 10);
  const young = t.filter((p) => Date.now() - Date.parse(p.created) <= 3 * 864e5).slice(0, 6);
  pick.push(...old, ...young);
}
const candles = {};
for (const p of pick) {
  const h = await get(`${G}/networks/solana/pools/${p.pool}/ohlcv/hour?aggregate=1&limit=168&currency=usd`);
  const m = await get(`${G}/networks/solana/pools/${p.pool}/ohlcv/minute?aggregate=5&limit=288&currency=usd`);
  candles[p.base] = { hour: h?.data?.attributes?.ohlcv_list || [], m5: m?.data?.attributes?.ohlcv_list || [] };
  process.stdout.write(`\rcandles ${Object.keys(candles).length}/${pick.length}`);
}
console.log();
fs.writeFileSync('candles.json', JSON.stringify(candles));
// holders for the same picks
const info = {};
for (const p of pick) { const r = await get(`${G}/networks/solana/tokens/${p.base}/info`); info[p.base] = r?.data?.attributes?.holders || null; }
fs.writeFileSync('holders.json', JSON.stringify(info, null, 1));
console.log('done');

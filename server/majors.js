// Majors: Bitcoin, Ethereum, Solana and other top coins from any chain. Markets are on PRICE (not market cap).
// The price that settles markets is a median of Pyth's on-chain price account (Solana mainnet) plus Coinbase,
// Kraken and OKX spot, read every tick. CoinGecko adds the logo, market cap, volume and 1h/24h change.
import { PublicKey } from '@solana/web3.js';
import { db, save } from './store.js';
import { mainnet } from './feeds.js';

export const MAJORS = [
  { id: 'BTC', name: 'Bitcoin', cg: 'bitcoin' },
  { id: 'ETH', name: 'Ethereum', cg: 'ethereum' },
  { id: 'SOL', name: 'Solana', cg: 'solana' },
  { id: 'XRP', name: 'XRP', cg: 'ripple' },
  { id: 'BNB', name: 'BNB', cg: 'binancecoin' },
  { id: 'DOGE', name: 'Dogecoin', cg: 'dogecoin' },
  { id: 'HYPE', name: 'Hyperliquid', cg: 'hyperliquid' },
  { id: 'SUI', name: 'Sui', cg: 'sui' },
  { id: 'LINK', name: 'Chainlink', cg: 'chainlink' },
  { id: 'AVAX', name: 'Avalanche', cg: 'avalanche-2' },
];
export const isMajor = (id) => MAJORS.some((m) => m.id === id);

const getJson = async (url) => { try { const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12000) }); return r.ok ? await r.json() : null; } catch { return null; } };

// Pyth feed ids, looked up once by symbol ("Crypto.BTC/USD")
const feeds = {};
async function feedIds() {
  for (const m of MAJORS) {
    if (feeds[m.id]) continue;
    const arr = await getJson(`https://hermes.pyth.network/v2/price_feeds?query=${m.id}&asset_type=crypto`);
    const f = (arr || []).find((x) => x.attributes?.symbol === `Crypto.${m.id}/USD`);
    if (f) feeds[m.id] = f.id;
  }
  return feeds;
}

// Pyth price accounts on Solana mainnet (Pyth push oracle, shard 0). Read straight from chain, no API key.
// PriceUpdateV2 layout: 8 discriminator, 32 write authority, verification level (1 or 2 bytes), then
// feed id 32, price i64, conf u64, exponent i32, publish time i64.
const PYTH_PUSH = new PublicKey('pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT');
const pda = (id) => { const shard = Buffer.alloc(2); shard.writeUInt16LE(0); return PublicKey.findProgramAddressSync([shard, Buffer.from(id, 'hex')], PYTH_PUSH)[0]; };
export async function pythOnChain() {
  const ids = Object.entries(await feedIds()); if (!ids.length) return {};
  const out = {};
  try {
    const accts = await mainnet.getMultipleAccountsInfo(ids.map(([, id]) => pda(id)));
    accts.forEach((a, i) => {
      if (!a) return;
      const d = a.data; let o = 40; o += d[o] === 0 ? 2 : 1;
      if (d.subarray(o, o + 32).toString('hex') !== ids[i][1]) return; o += 32;
      const price = Number(d.readBigInt64LE(o)) * 10 ** d.readInt32LE(o + 16), at = Number(d.readBigInt64LE(o + 20));
      out[ids[i][0]] = { price, age: Date.now() / 1000 - at };
    });
  } catch { /* RPC hiccup: exchanges still cover it */ }
  return out;
}
const KRAKEN = { BTC: 'XXBTZUSD', ETH: 'XETHZUSD', DOGE: 'XDGUSD', XRP: 'XXRPZUSD' };
// live price per major = median of Pyth on-chain (when updated in the last 3 minutes), Coinbase, Kraken and OKX.
// A median of independent sources means no single exchange print can settle a market.
export async function livePrices() {
  const syms = MAJORS.map((m) => m.id), src = Object.fromEntries(syms.map((s) => [s, {}]));
  const [py, cb, kr, okx] = await Promise.all([
    pythOnChain(),
    Promise.all(syms.map((s) => getJson(`https://api.coinbase.com/v2/prices/${s}-USD/spot`).then((j) => Number(j?.data?.amount) || null))),
    getJson(`https://api.kraken.com/0/public/Ticker?pair=${syms.map((s) => KRAKEN[s] || `${s}USD`).join(',')}`),
    getJson('https://www.okx.com/api/v5/market/tickers?instType=SPOT'),
  ]);
  const okxMap = Object.fromEntries((okx?.data || []).map((t) => [t.instId, Number(t.last)]));
  syms.forEach((s, i) => {
    if (py[s] && py[s].age < 180) src[s].pyth = py[s].price;
    if (cb[i]) src[s].coinbase = cb[i];
    const k = kr?.result?.[KRAKEN[s] || `${s}USD`]; if (k) src[s].kraken = Number(k.c[0]);
    const o = okxMap[`${s}-USD`] || okxMap[`${s}-USDT`]; if (o) src[s].okx = o;
  });
  const out = {};
  for (const s of syms) {
    const v = Object.values(src[s]).filter((x) => x > 0).sort((a, b) => a - b);
    if (v.length >= 2) out[s] = { price: v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2, sources: Object.keys(src[s]), pyth: py[s] || null };
  }
  return out;
}

let metaAt = 0;
// refresh prices (every tick) and CoinGecko details (every 5 minutes); writes price history used for settlement
export async function refreshMajors() {
  if (Date.now() - metaAt > 5 * 60e3) {
    const arr = await getJson(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${MAJORS.map((m) => m.cg).join(',')}&price_change_percentage=1h,24h`);
    if (Array.isArray(arr)) {
      metaAt = Date.now();
      for (const g of arr) {
        const m = MAJORS.find((x) => x.cg === g.id); if (!m) continue;
        const c = db.coins[m.id] || (db.coins[m.id] = { mint: m.id, firstSeen: Date.now() });
        Object.assign(c, { symbol: m.id, name: m.name, image: g.image, mc: g.market_cap, vol24: g.total_volume, liq: g.total_volume,
          ch1: g.price_change_percentage_1h_in_currency ?? 0, ch24: g.price_change_percentage_24h_in_currency ?? 0,
          url: `https://www.coingecko.com/en/coins/${g.id}`, cgPrice: g.current_price });
      }
    }
  }
  const px = await livePrices();
  for (const m of MAJORS) {
    const c = db.coins[m.id] || (db.coins[m.id] = { mint: m.id, symbol: m.id, name: m.name, firstSeen: Date.now() });
    const p = px[m.id];
    if (!(p?.price > 0)) continue;
    const price = p.price;
    Object.assign(c, { major: true, stage: 'major', tier: 'major', price, priceAt: Date.now(), sources: p.sources, tracked: true, checkedAt: Date.now() });
    c.eligible = true;
    c.checks = [
      { label: 'Pyth price account on Solana', need: 'live', have: !p.pyth ? 'unavailable' : p.pyth.age < 180 ? `in median (${Math.round(p.pyth.age)}s old)` : 'stale, left out', ok: true },
      { label: 'Price sources in the median', need: '2+', have: p.sources.join(', '), ok: p.sources.length >= 2 },
      { label: '24h volume', need: '$100M+', have: c.vol24 ? `$${(c.vol24 / 1e9).toFixed(1)}B` : 'unknown', ok: true },
    ];
    const h = db.history[m.id] || (db.history[m.id] = []);
    h.push([Date.now(), price]); while (h.length && h[0][0] < Date.now() - 26 * 36e5) h.shift();
  }
  save('coins'); save('history');
}

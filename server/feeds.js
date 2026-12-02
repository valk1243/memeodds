// Mainnet memecoin data: DexScreener (price, mcap, liquidity, volume), pump.fun curve (progress, creator),
// GeckoTerminal (holders, top-10 share, discovery), RPC (mint/freeze authority, dev balance).
import { createRequire } from 'node:module';
import { Connection, PublicKey } from '@solana/web3.js';
import { config } from './config.js';
const require = createRequire(import.meta.url);
const { OnlinePumpSdk } = require('@pump-fun/pump-sdk');

export const mainnet = new Connection(config.DATA_RPC, 'confirmed');
let pumpSdk = null; const pump = () => (pumpSdk ||= new OnlinePumpSdk(mainnet));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const QUOTES = new Set(['So11111111111111111111111111111111111111112', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v']);

async function getJson(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
      if (r.status === 429) { await sleep(4000 * (i + 1)); continue; }
      if (!r.ok) return null;
      return await r.json();
    } catch { await sleep(1500); }
  }
  return null;
}

// ---- Jupiter: one batch call gives mcap, total liquidity, holders, top-holder share, authorities, dev, organic score ----
export async function jupiter(mints) {
  const out = {};
  for (let i = 0; i < mints.length; i += 100) {
    const chunk = mints.slice(i, i + 100);
    const arr = await getJson(`https://lite-api.jup.ag/tokens/v2/search?query=${chunk.join(',')}`);
    for (const t of arr || []) {
      if (!chunk.includes(t.id)) continue;
      const v = (s) => (s ? (s.buyVolume || 0) + (s.sellVolume || 0) : 0);
      out[t.id] = {
        mint: t.id, symbol: t.symbol, name: t.name, image: t.icon || null, price: t.usdPrice || 0,
        mc: t.mcap || t.fdv || 0, liq: t.liquidity || 0, holders: t.holderCount ?? null,
        top10: t.audit?.topHoldersPercentage ?? null, authOk: t.audit ? !!(t.audit.mintAuthorityDisabled && t.audit.freezeAuthorityDisabled) : null,
        dev: t.dev || null, devPct: t.audit?.devBalancePercentage ?? null, organic: t.organicScore ?? null,
        launchpad: t.launchpad || null, graduated: !!t.graduatedPool, createdAt: t.firstPool?.createdAt ? Date.parse(t.firstPool.createdAt) : (t.createdAt ? Date.parse(t.createdAt) : null),
        ch5m: t.stats5m?.priceChange ?? 0, ch1: t.stats1h?.priceChange ?? 0, ch6: t.stats6h?.priceChange ?? 0, ch24: t.stats24h?.priceChange ?? 0,
        vol5m: v(t.stats5m), vol1: v(t.stats1h), vol24: v(t.stats24h), tx24: (t.stats24h?.numBuys || 0) + (t.stats24h?.numSells || 0),
        url: `https://jup.ag/tokens/${t.id}`, at: Date.now(),
      };
    }
  }
  return out;
}
export async function jupDiscover() {
  const found = new Set();
  for (const u of ['toptrending/1h', 'toptrending/6h', 'toptraded/24h', 'toporganicscore/1h']) {
    const arr = await getJson(`https://lite-api.jup.ag/tokens/v2/${u}?limit=100`);
    // memecoins only: launched on a launchpad (pump.fun, bags, ...) or tagged meme. Skips SOL, stables, stock tokens.
    for (const t of arr || []) if (t.id && !QUOTES.has(t.id) && (t.launchpad || (t.tags || []).includes('meme'))) found.add(t.id);
  }
  return [...found];
}

// ---- DexScreener: batch snapshot, best pair per token ----
export async function snapshot(mints) {
  const out = {};
  for (let i = 0; i < mints.length; i += 30) {
    const chunk = mints.slice(i, i + 30);
    const pairs = await getJson(`https://api.dexscreener.com/tokens/v1/solana/${chunk.join(',')}`);
    for (const p of pairs || []) {
      const m = p.baseToken?.address; if (!m || !chunk.includes(m)) continue;
      if (!QUOTES.has(p.quoteToken?.address) && p.dexId !== 'pumpfun') continue;
      const liq = Number(p.liquidity?.usd || 0);
      if (out[m] && out[m].liq >= liq) continue;
      out[m] = {
        mint: m, symbol: p.baseToken.symbol, name: p.baseToken.name, image: p.info?.imageUrl || null,
        price: Number(p.priceUsd || 0), mc: Number(p.marketCap || p.fdv || 0), liq,
        vol24: Number(p.volume?.h24 || 0), vol1: Number(p.volume?.h1 || 0), vol5m: Number(p.volume?.m5 || 0),
        ch5m: Number(p.priceChange?.m5 || 0), ch1: Number(p.priceChange?.h1 || 0), ch6: Number(p.priceChange?.h6 || 0), ch24: Number(p.priceChange?.h24 || 0),
        tx24: (p.txns?.h24?.buys || 0) + (p.txns?.h24?.sells || 0), dex: p.dexId, pair: p.pairAddress,
        createdAt: p.pairCreatedAt || null, url: p.url, at: Date.now(),
      };
    }
  }
  return out;
}

// ---- all pools for one token: total SOL/USDC liquidity (the batch endpoint above only returns one pool) ----
export async function pools(mint) {
  const pairs = await getJson(`https://api.dexscreener.com/token-pairs/v1/solana/${mint}`);
  if (!Array.isArray(pairs)) return null;
  let liq = 0, onCurve = false, onDex = false, oldest = null;
  for (const p of pairs) {
    if (p.baseToken?.address !== mint) continue;
    if (p.dexId === 'pumpfun') { onCurve = true; continue; }
    if (!QUOTES.has(p.quoteToken?.address)) continue;
    liq += Number(p.liquidity?.usd || 0); onDex = true;
    if (p.pairCreatedAt && (!oldest || p.pairCreatedAt < oldest)) oldest = p.pairCreatedAt;
  }
  return { liq, onCurve, onDex, oldest, count: pairs.length };
}

// ---- pump.fun bonding curve ----
let globalCache = null;
export async function curve(mint) {
  try {
    const sdk = pump();
    globalCache ||= await sdk.fetchGlobal();
    const bc = await sdk.fetchBondingCurve(new PublicKey(mint));
    if (!bc) return null;
    const n = (x) => (x == null ? null : Number(x.toString()));
    const init = n(globalCache?.initialRealTokenReserves) || 793_100_000e6;
    const left = n(bc.realTokenReserves);
    const sol = n(bc.realQuoteReserves ?? bc.realSolReserves) || 0; // renamed in newer pump-sdk
    return {
      complete: !!bc.complete, creator: bc.creator?.toBase58?.() || String(bc.creator || '') || null,
      progress: bc.complete ? 1 : Math.max(0, Math.min(1, 1 - left / init)),
      solIn: sol / 1e9,
    };
  } catch { return null; }
}

// ---- GeckoTerminal: holders + concentration (rate limited: keep calls rare) ----
const holderCache = new Map();
export async function holders(mint, maxAgeMs = 10 * 60e3) {
  const c = holderCache.get(mint);
  if (c && Date.now() - c.at < maxAgeMs) return c;
  const j = await getJson(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${mint}/info`);
  const h = j?.data?.attributes?.holders;
  const v = { count: h?.count ?? null, top10: h?.distribution_percentage?.top_10 != null ? Number(h.distribution_percentage.top_10) : null, at: Date.now() };
  holderCache.set(mint, v);
  return v;
}

// ---- RPC: authorities + a wallet's balance of a token ----
export async function authorities(mint) {
  try {
    const a = await mainnet.getParsedAccountInfo(new PublicKey(mint));
    const info = a.value?.data?.parsed?.info;
    return { mintAuthority: info?.mintAuthority || null, freezeAuthority: info?.freezeAuthority || null, supply: Number(info?.supply || 0) / 10 ** (info?.decimals || 6), program: a.value?.owner?.toBase58() };
  } catch { return null; }
}
export async function walletBalance(owner, mint) {
  try {
    const r = await mainnet.getParsedTokenAccountsByOwner(new PublicKey(owner), { mint: new PublicKey(mint) });
    return r.value.reduce((s, a) => s + (a.account.data.parsed.info.tokenAmount.uiAmount || 0), 0);
  } catch { return null; }
}

// ---- discovery: what memecoins are people trading right now ----
export async function discover() {
  const found = new Set();
  // Jupiter covers trending/traded coins; Gecko adds busy coins still on the pump.fun curve
  for (const m of await jupDiscover()) found.add(m);
  const urls = ['https://api.geckoterminal.com/api/v2/networks/solana/dexes/pump-fun/pools?page=1&sort=h24_volume_usd_desc'];
  for (const u of urls) {
    const j = await getJson(u);
    for (const p of j?.data || []) {
      const base = p.relationships?.base_token?.data?.id?.replace('solana_', '');
      const quote = p.relationships?.quote_token?.data?.id?.replace('solana_', '');
      if (base && !QUOTES.has(base) && QUOTES.has(quote)) found.add(base);
    }
    await sleep(2500);
  }
  const boosts = await getJson('https://api.dexscreener.com/token-boosts/top/v1');
  for (const b of boosts || []) if (b.chainId === 'solana' && b.tokenAddress) found.add(b.tokenAddress);
  return [...found];
}

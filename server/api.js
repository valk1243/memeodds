import express from 'express';
import { keccak_256 } from '@noble/hashes/sha3';
import { config, isDevnet } from './config.js';
import { db, save } from './store.js';
import { priceYes } from './amm.js';
import { TIERS, eligibility, fmtUsd } from './tiers.js';
import { checkCoin, status } from './engine.js';
import { isMajor } from './majors.js';
import * as perps from './perps.js';
import { modelInfo } from './model.js';
import * as trade from './trade.js';
import * as chain from './chain.js';

export const api = express.Router();
const wrap = (fn) => async (req, res) => { try { res.json(await fn(req, res)); } catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong.' }); if (!e.status) console.error('[memeodds]', e); } };
const bad = (m, s = 400) => Object.assign(new Error(m), { status: s });
const hits = new Map();
const limit = (n) => (req, res, next) => { const k = req.ip + req.path; const now = Date.now(); const a = (hits.get(k) || []).filter((t) => now - t < 60e3); if (a.length >= n) return res.status(429).json({ error: 'Slow down a little.' }); a.push(now); hits.set(k, a); next(); };

const pubMarket = (m) => ({
  id: m.id, mint: m.mint, symbol: m.symbol, tier: m.tier, kind: m.kind, group: m.group || null, groupTitle: m.groupTitle || null,
  question: m.question, detail: m.detail, rule: m.rule, endsAt: m.endsAt, closesAt: m.closesAt, createdAt: m.createdAt,
  status: m.status, result: m.result, note: m.note || null, yes: priceYes(m.amm), p0: m.p0, volume: m.volume, trades: m.trades,
  cap: m.cap, room: { yes: Math.max(0, m.cap - m.oi.yes), no: Math.max(0, m.cap - m.oi.no) }, params: m.params, yesMint: m.yesMint, noMint: m.noMint,
});
const pubCoin = (c) => c && ({
  mint: c.mint, symbol: c.symbol, name: c.name, image: c.image, mc: c.mc, liq: c.liq, vol24: c.vol24, ch1: c.ch1, ch24: c.ch24, ch5m: c.ch5m,
  holders: c.holders ?? null, top10: c.top10 ?? null, stage: c.stage, progress: c.progress ?? null, tier: c.tier, eligible: !!c.eligible,
  createdAt: c.createdAt, url: c.url, checks: c.checks || [], creator: c.creator || null, major: !!c.major, price: c.price ?? null,
});
const liveFor = (mint) => Object.values(db.markets).filter((m) => m.mint === mint && (m.status === 'open' || m.status === 'closed'));

api.get('/home', wrap(() => {
  const tiers = TIERS.map((t) => {
    const coins = Object.values(db.coins).filter((c) => c.tracked && c.tier === t.key && liveFor(c.mint).length)
      .sort((a, b) => liveFor(b.mint).reduce((s, m) => s + m.volume, 0) - liveFor(a.mint).reduce((s, m) => s + m.volume, 0) || (b.vol24 || 0) - (a.vol24 || 0));
    return { key: t.key, name: t.name, blurb: t.blurb, coins: coins.map((c) => ({ coin: pubCoin(c), markets: liveFor(c.mint).filter((m) => m.status === 'open').sort((a, b) => b.volume - a.volume || a.endsAt - b.endsAt).slice(0, 3).map(pubMarket), count: liveFor(c.mint).length })) };
  });
  const open = Object.values(db.markets).filter((m) => m.status === 'open');
  // closing soon, but varied: at most 2 of each question type
  const perKind = {}; const ending = open.sort((a, b) => a.closesAt - b.closesAt).filter((m) => (perKind[m.kind] = (perKind[m.kind] || 0) + 1) <= 2).slice(0, 9).map(pubMarket);
  const settled = Object.values(db.markets).filter((m) => m.status === 'settled').sort((a, b) => b.settledAt - a.settledAt).slice(0, 8).map(pubMarket);
  return { tiers, ending, settled, totals: db.totals, live: open.length, mode: { onchain: trade.mode.onchain, cluster: config.CLUSTER }, worldId: !!config.WORLD_APP_ID };
}));

api.get('/coin/:mint', wrap(async (req) => {
  const mint = req.params.mint;
  if (!chain.isAddr(mint) && !isMajor(mint)) throw bad('That is not a Solana token address.');
  let c = db.coins[mint];
  if (!isMajor(mint) && (!c || Date.now() - (c.checkedAt || 0) > 5 * 60e3 || !c.checks)) c = await checkCoin(mint);
  if (!c) throw bad('Price feed for that coin is still loading. Try again in a few seconds.', 404);
  if (!c) throw bad('No SOL or USDC trading pair found for that token.', 404);
  const markets = Object.values(db.markets).filter((m) => m.mint === mint).sort((a, b) => (a.status === 'settled') - (b.status === 'settled') || a.endsAt - b.endsAt).map(pubMarket);
  const hist = (db.history[mint] || []).filter(([t]) => t > Date.now() - 24 * 36e5);
  const step = Math.max(1, Math.floor(hist.length / 300));
  const tier = TIERS.find((t) => t.key === c.tier);
  const ps = perps.spec(c);
  return { perp: ps ? { maxLev: ps.lev } : null, coin: pubCoin(c), markets, history: hist.filter((_, i) => i % step === 0), tier: tier ? { key: tier.key, name: tier.name, blurb: tier.blurb } : null, trades: db.trades.filter((t) => t.mint === mint).slice(0, 20) };
}));

api.get('/market/:id', wrap((req) => {
  const m = db.markets[req.params.id]; if (!m) throw bad('Market not found.', 404);
  return { market: pubMarket(m), coin: pubCoin(db.coins[m.mint]), trades: db.trades.filter((t) => t.id === m.id).slice(0, 30) };
}));

api.post('/quote', limit(120), wrap((req) => {
  const b = req.body || {}, m = db.markets[b.id];
  return trade.quote(m, b.side, b.action || 'buy', Number(b.amount));
}));

api.post('/trade', limit(30), wrap(async (req) => {
  const b = req.body || {}, m = db.markets[b.id]; if (!m) throw bad('Market not found.', 404);
  if (!chain.isAddr(b.wallet)) throw bad('Connect a wallet first.');
  if (!trade.mode.onchain) return { paper: true, ...trade.paperTrade(m, b.wallet, b.side, b.action || 'buy', Number(b.amount)) };
  return trade.buildTrade(m, b.wallet, b.side, b.action || 'buy', Number(b.amount));
}));
api.post('/trade/send', limit(30), wrap((req) => trade.sendTrade(String(req.body?.quoteId || ''), String(req.body?.tx || ''))));

api.post('/redeem', limit(20), wrap(async (req) => {
  const b = req.body || {}, m = db.markets[b.id]; if (!m) throw bad('Market not found.', 404);
  if (!chain.isAddr(b.wallet)) throw bad('Connect a wallet first.');
  return trade.redeem(m, b.wallet);
}));
api.post('/redeem/send', limit(20), wrap((req) => trade.sendRedeem(String(req.body?.quoteId || ''), String(req.body?.tx || ''))));

api.get('/me/:wallet', wrap(async (req) => {
  const w = req.params.wallet; if (!chain.isAddr(w)) throw bad('Bad wallet.');
  const ps = db.positions[w] || {};
  const rows = Object.entries(ps).map(([id, p]) => {
    const m = db.markets[id]; if (!m) return null;
    const yv = m.status === 'settled' ? (m.result === 'yes' ? 1 : m.result === 'no' ? 0 : m.finalPrice) : priceYes(m.amm);
    const value = p.yes * yv + p.no * (1 - yv);
    return { market: pubMarket(m), yes: p.yes, no: p.no, cost: p.cost, paid: p.paid, value, claimable: m.status === 'settled' && value > 1e-6 };
  }).filter((r) => r && (r.yes > 1e-6 || r.no > 1e-6 || r.paid > 0));
  const balance = trade.mode.onchain ? await chain.tokenBal(w, config.USDC_MINT) : trade.paperBalance(w);
  return { wallet: w, balance, positions: rows, human: !!db.humans[w], onchain: trade.mode.onchain };
}));

api.post('/faucet', limit(5), wrap(async (req) => {
  if (!isDevnet()) throw bad('Faucet is devnet only.');
  const w = String(req.body?.wallet || ''); if (!chain.isAddr(w)) throw bad('Connect a wallet first.');
  const last = db.faucet[w] || 0; if (Date.now() - last < 6 * 36e5) throw bad('One faucet claim every 6 hours.');
  db.faucet[w] = Date.now(); save('faucet');
  if (!trade.mode.onchain) { db.paper ||= {}; db.paper[w] = (db.paper[w] ?? 1000) + config.FAUCET_USDC; save('positions'); return { paper: true, amount: config.FAUCET_USDC }; }
  const sig = await chain.faucet(w, config.FAUCET_USDC);
  return { amount: config.FAUCET_USDC, sig };
}));

// World ID: verify a proof from IDKit through World's cloud verifier, then mark the wallet as a unique human
api.post('/human', limit(10), wrap(async (req) => {
  if (!config.WORLD_APP_ID) throw bad('World ID is not set up yet.', 503);
  const { wallet, proof } = req.body || {}; if (!chain.isAddr(wallet) || !proof) throw bad('Missing wallet or proof.');
  // World's v2 verifier wants signal_hash = keccak256(signal) >> 8, the same hash IDKit applies to the wallet
  const h = keccak_256(new TextEncoder().encode(wallet));
  const signal_hash = '0x' + (BigInt('0x' + Buffer.from(h).toString('hex')) >> 8n).toString(16).padStart(64, '0');
  const r = await fetch(`https://developer.worldcoin.org/api/v2/verify/${config.WORLD_APP_ID}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nullifier_hash: proof.nullifier_hash, merkle_root: proof.merkle_root, proof: proof.proof, verification_level: proof.verification_level, action: config.WORLD_ACTION, signal_hash }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw bad(j.detail || 'World ID could not verify that proof.');
  if (Object.values(db.humans).some((h) => h.nullifier === proof.nullifier_hash)) throw bad('That World ID is already linked to another wallet.');
  db.humans[wallet] = { at: Date.now(), nullifier: proof.nullifier_hash }; save('humans');
  return { ok: true };
}));

// ---------- perps ----------
const perpMint = (s) => { const m = String(s || ''); if (!chain.isAddr(m) && !isMajor(m)) throw bad('Unknown market.'); return m; };
api.get('/perps', wrap(() => ({ markets: perps.listMarkets(), stats: perps.stats(), feeBps: config.PERP_FEE_BPS, onchain: trade.mode.onchain })));
api.get('/perps/m/:mint', wrap((req) => {
  const c = db.coins[perpMint(req.params.mint)]; if (!c || !perps.spec(c)) throw bad('No perp market for that coin.', 404);
  const h = perps.priceHistory(c); const step = Math.max(1, Math.floor(h.length / 300));
  return { market: perps.marketView(c), history: h.filter((_, i) => i % step === 0), feed: perps.stats().feed.filter((f) => f.symbol === c.symbol).slice(0, 15) };
}));
api.get('/perps/me/:wallet', wrap((req) => { const w = req.params.wallet; if (!chain.isAddr(w)) throw bad('Bad wallet.'); return perps.mine(w); }));
api.post('/perps/quote', limit(120), wrap((req) => perps.quote({ ...req.body, mint: perpMint(req.body?.mint) })));
api.post('/perps/open', limit(30), wrap(async (req) => {
  const b = req.body || {}; if (!chain.isAddr(b.wallet)) throw bad('Connect a wallet first.');
  const body = { ...b, mint: perpMint(b.mint) };
  if (!trade.mode.onchain) return { paper: true, ...perps.openPaper(b.wallet, body) };
  return perps.buildOpen(b.wallet, body);
}));
api.post('/perps/open/send', limit(30), wrap((req) => perps.sendOpen(String(req.body?.quoteId || ''), String(req.body?.tx || ''))));
// note: in practice mode actions are tied to the wallet address only; on chain, payouts always go to the position's own wallet
api.post('/perps/close', limit(30), wrap((req) => { const b = req.body || {}; if (!chain.isAddr(b.wallet)) throw bad('Connect a wallet first.'); return perps.close(b.wallet, String(b.id), Number(b.fraction) || 1, trade.mode.onchain); }));
api.post('/perps/tpsl', limit(30), wrap((req) => { const b = req.body || {}; if (!chain.isAddr(b.wallet)) throw bad('Connect a wallet first.'); return perps.setTpSl(b.wallet, String(b.id), b.tp, b.sl); }));

api.get('/requirements', wrap(() => ({ tiers: TIERS.map((t) => ({ key: t.key, name: t.name, blurb: t.blurb, req: t.req, capUsd: t.capUsd, capLiq: t.capLiq })), model: modelInfo() })));
api.get('/status', wrap(() => ({ ...status, onchain: trade.mode.onchain, houseSol: trade.mode.houseSol, house: chain.house?.publicKey.toBase58() || null, usdc: config.USDC_MINT || null, coins: Object.keys(db.coins).length, tracked: Object.values(db.coins).filter((c) => c.tracked).length, markets: Object.keys(db.markets).length, worldAppId: config.WORLD_APP_ID || null, worldAction: config.WORLD_ACTION })));
api.get('/leaders', wrap(() => {
  const by = {};
  for (const [w, ps] of Object.entries(db.positions)) for (const [id, p] of Object.entries(ps)) {
    const m = db.markets[id]; if (!m) continue;
    const yv = m.status === 'settled' ? (m.result === 'yes' ? 1 : m.result === 'no' ? 0 : m.finalPrice) : priceYes(m.amm);
    const pnl = p.yes * yv + p.no * (1 - yv) + p.paid - p.cost;
    (by[w] ||= { wallet: w, pnl: 0, markets: 0, human: !!db.humans[w] }); by[w].pnl += pnl; by[w].markets++;
  }
  // perps count too: realized PnL plus open positions marked to market
  for (const [w, pnl] of Object.entries(perps.realized())) { (by[w] ||= { wallet: w, pnl: 0, markets: 0, human: !!db.humans[w] }); by[w].pnl += pnl; by[w].perps = true; }
  return Object.values(by).sort((a, b) => b.pnl - a.pnl).slice(0, 50);
}));

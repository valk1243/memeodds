// MEMEODDS front end: router, wallet (Solflare or Phantom), markets, trading, portfolio.
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = async (p, body) => { const r = await fetch('/api' + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Request failed'); return j; };
const usd = (n) => n == null ? '—' : n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 1 : 2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : `$${n.toFixed(2)}`;
// prices with enough digits to see moves: $59,607 / $72.36 / $0.9473 / $0.0000021200
const px = (v) => v == null || !(v > 0) ? '—' : v >= 1000 ? `$${Math.round(v).toLocaleString('en-US')}` : v >= 100 ? `$${v.toFixed(2)}` : v >= 1 ? `$${v.toFixed(3)}` : `$${v.toFixed(Math.min(12, Math.max(4, 3 - Math.floor(Math.log10(v)))))}`;
const val = (c) => (c?.major ? px(c.price) : usd(c?.mc)); // majors show price, memecoins show market cap
const sym = (c) => `${c?.major ? '' : '$'}${esc(String(c?.symbol ?? '').replace(/^\$/, ''))}`; // some tickers already start with $
const money = (n) => `$${(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const cents = (p) => `${Math.max(1, Math.min(99, Math.round(p * 100)))}¢`;
const pct = (p) => `${Math.round(p * 100)}%`;
const short = (a) => a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '';
const left = (t) => { const s = Math.max(0, (t - Date.now()) / 1000); if (s < 3600) return `${Math.floor(s / 60)}m ${String(Math.floor(s % 60)).padStart(2, '0')}s`; if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`; };
// live countdowns: any .cd[data-t] ticks every second; under 10 minutes it turns amber
const cd = (t) => `<span class="cd${t - Date.now() < 600000 ? ' hot' : ''}" data-t="${t}">${left(t)}</span>`;
setInterval(() => document.querySelectorAll('.cd[data-t]').forEach((el) => { const t = +el.dataset.t; el.textContent = left(t); el.classList.toggle('hot', t - Date.now() < 600000); }), 1000);
// odds bar + odds movement since the market opened + a flash when odds change between refreshes
const bar = (p) => `<div class="bar"><i style="width:${Math.round(p * 100)}%"></i></div>`;
const seen = new Map();
const flash = (m) => { const was = seen.get(m.id); seen.set(m.id, m.yes); return was == null || Math.abs(was - m.yes) < 0.005 ? '' : m.yes > was ? ' fu' : ' fd'; };
const moved = (m, idle = '') => { const d = Math.round((m.yes - (m.p0 ?? m.yes)) * 100); return d ? `<span class="dl ${d > 0 ? 'up' : 'dn'}">${d > 0 ? '+' : ''}${d} since open</span>` : idle; };
const IMG = new Map();
const avm = (mint, sym, cls = 'sm') => av({ image: IMG.get(mint), symbol: sym }, false).replace('class="av"', `class="av ${cls}"`);
const chg = (x) => x == null ? '' : `<span class="${x >= 0 ? 'up' : 'dn'}">${x >= 0 ? '+' : ''}${Number(x).toFixed(1)}%</span>`;
const av = (c, big) => `<div class="av${big ? ' big' : ''}">${c?.image ? `<img src="${esc(c.image)}" alt="" loading="lazy" onerror="this.remove()">` : ''}${esc((c?.symbol || '?')[0])}</div>`;
let toastT; const toast = (m) => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 4200); };
const S = { wallet: null, provider: null, onchain: false, me: null };

// ---------- wallet ----------
function providers() { const p = []; if (window.solflare?.isSolflare) p.push(['Solflare', window.solflare]); if (window.phantom?.solana?.isPhantom) p.push(['Phantom', window.phantom.solana]); else if (window.solana?.isPhantom) p.push(['Phantom', window.solana]); return p; }
async function connect() {
  const list = providers();
  if (!list.length) { window.open('https://solflare.com', '_blank'); return toast('Install Solflare or Phantom to trade.'); }
  const [name, p] = list[0];
  try { await p.connect(); S.provider = p; S.wallet = (p.publicKey).toString(); localStorage.wallet = name; paintWallet(); refreshMe(); toast(`Connected ${name}`); route(); }
  catch { toast('Wallet connection cancelled.'); }
}
function paintWallet() {
  const b = $('#wallet'); b.textContent = S.wallet ? `${short(S.wallet)}${S.me ? ' · ' + money(S.me.balance) : ''}` : 'Connect wallet';
  $('#faucetB').hidden = !S.wallet;
}
async function refreshMe() { if (!S.wallet) return; try { S.me = await api('/me/' + S.wallet); paintWallet(); } catch { /* */ } }
$('#wallet').onclick = () => S.wallet ? go('/portfolio') : connect();
$('#faucetB').onclick = async () => { try { const r = await api('/faucet', { wallet: S.wallet }); toast(`Added ${r.amount} test USDC.`); refreshMe(); } catch (e) { toast(e.message); } };
async function signAndSend(path, quoteId, b64) {
  const tx = solanaWeb3.Transaction.from(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  const signed = await S.provider.signTransaction(tx);
  const out = btoa(String.fromCharCode(...signed.serialize({ requireAllSignatures: false })));
  return api(path, { quoteId, tx: out });
}
window.addEventListener('load', () => { const n = localStorage.wallet; const p = providers().find(([k]) => k === n); if (p) p[1].connect({ onlyIfTrusted: true }).then(() => { S.provider = p[1]; S.wallet = p[1].publicKey.toString(); paintWallet(); refreshMe(); }).catch(() => {}); });

// ---------- router ----------
const routes = [[/^\/$/, home], [/^\/coin\/([1-9A-HJ-NP-Za-km-z]{32,44}|[A-Z]{2,6})\/?$/, coinPage], [/^\/portfolio\/?$/, portfolio], [/^\/leaders\/?$/, leaders], [/^\/how\/?$/, how], [/^\/perps\/?$/, () => perpsPage()], [/^\/perps\/([1-9A-HJ-NP-Za-km-z]{32,44}|[A-Z]{2,6})\/?$/, (m) => perpsPage(m)]];
let timer;
function go(p) { history.pushState({}, '', p); route(); window.scrollTo(0, 0); }
async function route() {
  clearInterval(timer); clearInterval(perpTimer);
  const p = location.pathname;
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('on', a.getAttribute('href') === p || (a.getAttribute('href') !== '/' && p.startsWith(a.getAttribute('href') + '/'))));
  for (const [re, fn] of routes) { const m = p.match(re); if (m) return fn(...m.slice(1)); }
  $('#view').innerHTML = '<div class="empty">Page not found.</div>';
}
document.addEventListener('click', (e) => { const a = e.target.closest('a[data-link]'); if (a) { e.preventDefault(); go(a.getAttribute('href')); } });
window.onpopstate = route;
$('#searchF').onsubmit = (e) => { e.preventDefault(); const v = $('#searchI').value.trim(); if (v) { $('#searchI').value = ''; go('/coin/' + (MAJ[v.toLowerCase()] || v)); } };

const MAJ = { btc: 'BTC', bitcoin: 'BTC', eth: 'ETH', ethereum: 'ETH', sol: 'SOL', solana: 'SOL', xrp: 'XRP', ripple: 'XRP', bnb: 'BNB', doge: 'DOGE', dogecoin: 'DOGE', hype: 'HYPE', hyperliquid: 'HYPE', sui: 'SUI', link: 'LINK', chainlink: 'LINK', avax: 'AVAX', avalanche: 'AVAX' };
// ---------- ticker tape (all pages) ----------
function paintTape(d) {
  const coins = d.tiers.flatMap((t) => t.coins);
  coins.forEach(({ coin: c }) => c.image && IMG.set(c.mint, c.image));
  if (!coins.length || Date.now() - (paintTape.at || 0) < 120000) return; // repaint rarely so the scroll doesn't jump
  paintTape.at = Date.now();
  const item = ({ coin: c, markets }) => { const m = markets[0]; return `<a href="/coin/${c.mint}" data-link>${c.image ? `<img src="${esc(c.image)}" alt="" loading="lazy">` : '<span class="ti"></span>'}<b>${sym(c)}</b><span class="mono">${val(c)}</span>${chg(c.ch1)}${m ? `<span class="dim">·</span><span>${esc(m.question.replace(/\?$/, ''))}</span><span class="mono ${m.yes >= 0.5 ? 'up' : ''}">${pct(m.yes)}</span>` : ''}</a>`; };
  const run = coins.map(item).join('');
  $('#tape').innerHTML = `<div class="run">${run}${run}</div>`;
}
const loadTape = () => api('/home').then(paintTape).catch(() => {});

// ---------- home ----------
let homeTier = null;
const RANGE = { fresh: ['Under $1M', 1], runner: ['$1M to $10M', 2], established: ['$10M to $100M', 3], blue: ['$100M and up', 4], major: ['BTC, ETH, SOL and more', 5] };
// featured market: most traded open market, then the closest to a coin flip with time left
function featured(d) {
  const all = d.tiers.flatMap((t) => t.coins.flatMap(({ coin, markets }) => markets.filter((m) => m.status === 'open' && m.closesAt - Date.now() > 15 * 60000).map((m) => ({ m, coin }))));
  all.sort((a, b) => (b.m.volume - a.m.volume) || (Math.abs(a.m.yes - 0.5) - Math.abs(b.m.yes - 0.5)) || (b.coin.mc - a.coin.mc));
  return all.find((x) => x.coin.image) || all[0];
}
function gauge(p) {
  const L = Math.PI * 56;
  return `<div class="gauge"><svg viewBox="0 0 132 76"><path d="M10 68 A56 56 0 0 1 122 68" fill="none" stroke="rgba(229,154,140,.2)" stroke-width="7" stroke-linecap="round"/>
    <path class="arc" d="M10 68 A56 56 0 0 1 122 68" fill="none" stroke="#8fd6a8" stroke-width="7" stroke-linecap="round" stroke-dasharray="${L}" stroke-dashoffset="${L * (1 - p)}"/></svg><b>${pct(p)}</b><small>chance</small></div>`;
}
const spotlight = (f) => { if (!f) return ''; const { m, coin: c } = f; return `<div class="spot rv" style="animation-delay:.15s">
  ${c.image ? `<div class="bgimg" style="background-image:url('${esc(c.image)}')"></div>` : ''}
  <div class="tag"><span class="k">Featured market</span><span class="badge plain mono">closes in ${cd(m.closesAt)}</span></div>
  <a class="chead" href="/coin/${c.mint}?m=${m.id}" data-link style="padding:0">${av(c)}<div><b>${sym(c)}</b><div class="sub">${esc(c.name || '')}</div></div><div class="rt">${val(c)}<div style="font-size:12px">${chg(c.ch1)} <span class="dim">1h</span></div></div></a>
  <h3>${esc(m.question)}</h3><div class="det">${esc(m.detail || '')}</div>
  <div class="gaugew">${gauge(m.yes)}<div class="gside"><div class="row"><span>$10 on Yes pays about</span><b class="up">${money(10 / Math.max(0.01, m.yes))}</b></div><div class="row"><span>$10 on No pays about</span><b class="dn">${money(10 / Math.max(0.01, 1 - m.yes))}</b></div><div class="row" style="border:0;padding:0"><span>Max payout</span><b>${money(m.cap)}</b></div></div></div>
  <div class="yn"><a class="y" href="/coin/${c.mint}?m=${m.id}" data-link>Yes ${cents(m.yes)}</a><a class="n" href="/coin/${c.mint}?m=${m.id}" data-link>No ${cents(1 - m.yes)}</a></div></div>`; };
async function home() {
  const v = $('#view');
  const first = !v.querySelector('.hero');
  if (first) v.innerHTML = '<div class="grid" style="margin-top:40px"><div class="skel"></div><div class="skel"></div><div class="skel"></div></div>';
  let d; try { d = await api('/home'); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  paintTape(d);
  d.settled = d.settled.filter((m) => m.tier !== 'curve');
  S.onchain = d.mode.onchain;
  $('#net').textContent = d.mode.cluster === 'devnet' ? (d.mode.onchain ? 'Devnet · test USDC' : 'Beta · practice balance') : 'Mainnet'; $('#net').className = 'badge dev';
  const tiers = d.tiers.filter((t) => t.coins.length);
  if (!homeTier || !tiers.find((t) => t.key === homeTier)) homeTier = tiers.find((x) => x.key !== 'major')?.key || tiers[0]?.key || 'fresh';
  const t = d.tiers.find((x) => x.key === homeTier);
  const a = (i) => first ? ` rv" style="animation-delay:${Math.min(i, 12) * 0.04}s` : '';
  v.innerHTML = `
  <section class="hero">
    <div class="${first ? 'rv' : ''}"><div class="k">Kalshi for memecoins</div><h1 class="serif" style="margin-top:16px">Call it <em>before</em><br>it happens.</h1>
      <p>Yes or no markets on Solana memecoins and top coins like Bitcoin and Ethereum. Go long or short on any of them. Every coin gets questions that fit its size, odds open from real data, and every market settles on its own.</p>
      <div class="kpis"><div class="live"><b>${d.live}</b><small>live markets</small></div><div><b>${tiers.reduce((s, x) => s + x.coins.length, 0)}</b><small>coins listed</small></div><div><b>${usd(d.totals.volume)}</b><small>traded</small></div><div><b>${d.totals.settled}</b><small>settled by the chain</small></div></div></div>
    ${spotlight(featured(d))}
  </section>
  <div class="rail">${d.tiers.map((x, i) => { const [rg, n] = RANGE[x.key] || ['', i + 1]; return `<button data-t="${x.key}" class="${x.key === homeTier ? 'on' : ''}"><div class="i">0${i + 1}<span>${x.coins.length} coins</span></div><b>${esc(x.name)}</b><small>${rg}</small><div class="sz">${[1, 2, 3, 4, 5].map((k) => `<i class="${k <= n ? 'f' : ''}"></i>`).join('')}</div></button>`; }).join('')}</div>
  <div class="tierhead"><h2 class="serif">${esc(t?.name || '')}</h2><span class="mute">${esc(t?.blurb || '')}</span></div>
  ${t && t.coins.length ? `<div class="grid">${t.coins.map((x, i) => coinCard(x, a(i))).join('')}</div>` : `<div class="empty">No coins in this tier pass the listing rules right now. Paste a CA above to check one.</div>`}
  <div class="lists">
    <div><h3 class="sec">Closing soon <small>last call before trading stops</small></h3>
      <div class="list">${d.ending.map((m) => `<a class="lrow" href="/coin/${m.mint}?m=${m.id}" data-link>${avm(m.mint, m.symbol)}<div class="q"><b>$${esc(m.symbol)}</b>${esc(m.question)}${bar(m.yes)}</div><div class="pct ${m.yes >= 0.5 ? 'up' : ''}${flash(m)}">${pct(m.yes)}</div>${cd(m.closesAt)}</a>`).join('') || '<div class="empty" style="border:0">Nothing closing soon.</div>'}</div></div>
    <div><h3 class="sec">Just settled <small>read from the chain</small></h3>
      <div class="list">${d.settled.length ? d.settled.map((m) => `<a class="lrow s" href="/coin/${m.mint}" data-link>${avm(m.mint, m.symbol)}<div class="q"><b>$${esc(m.symbol)}</b>${esc(m.question)}<div class="dim" style="font-size:11.5px;margin-top:4px">${esc(m.note || '')}</div></div><span class="res ${m.result}">${m.result === 'void' ? 'Void' : m.result.toUpperCase()}</span></a>`).join('') : '<div class="empty" style="border:0">The first markets settle soon.</div>'}</div></div>
  </div>`;
  v.querySelectorAll('.rail button').forEach((b) => b.onclick = () => { homeTier = b.dataset.t; v.innerHTML = ''; home(); });
  timer = setInterval(home, 20000);
}
const coinCard = ({ coin: c, markets, count }, anim = '') => `<a class="ccard${anim}" href="/coin/${c.mint}" data-link>
  ${c.image ? `<div class="glow" style="background-image:url('${esc(c.image)}')"></div>` : ''}
  <div class="chead">${av(c)}<div><b>${sym(c)}</b><div class="sub">${esc(c.name || '')}${c.major ? ' · live price' : ''}${c.stage === 'curve' && c.progress != null ? ` · curve ${Math.round(c.progress * 100)}%` : ''}</div></div>
  <div class="rt">${val(c)}<div style="font-size:12px">${chg(c.ch1)} <span class="dim">1h</span></div></div></div>
  ${c.stage === 'curve' && c.progress != null ? `<div class="curvebar"><i style="width:${Math.round(c.progress * 100)}%"></i></div>` : ''}
  ${markets.map(mrow).join('')}<div class="more"><span>${count > markets.length ? `${count - markets.length} more market${count - markets.length > 1 ? 's' : ''}` : `${count} market${count > 1 ? 's' : ''}`}</span></div></a>`;
const mrow = (m) => `<div class="mrow"><div class="q">${esc(m.question)}<small>${m.status === 'open' ? `closes in ${cd(m.closesAt)}` : 'trading closed'} · ${usd(m.volume)} traded</small></div><div class="pct ${m.yes >= 0.5 ? 'up' : ''}${flash(m)}">${pct(m.yes)}${moved(m)}</div><div class="yn"><span class="pill y">Yes ${cents(m.yes)}</span><span class="pill n">No ${cents(1 - m.yes)}</span></div>${bar(m.yes)}</div>`;

// ---------- coin page ----------
const T = { id: null, side: 'yes', action: 'buy', amount: 25 };
async function coinPage(mint) {
  const v = $('#view');
  v.innerHTML = '<div class="empty">Checking this coin…</div>';
  let d; try { d = await api('/coin/' + mint); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const want = new URLSearchParams(location.search).get('m');
  const open = d.markets.filter((m) => m.status === 'open');
  if (!T.id || !d.markets.find((m) => m.id === T.id)) T.id = (want && d.markets.find((m) => m.id === want)?.id) || open[0]?.id || null;
  paintCoin(d);
  timer = setInterval(async () => { try { const n = await api('/coin/' + mint); paintCoin(n, true); } catch { /* */ } }, 15000);
}
function paintCoin(d, soft) {
  const c = d.coin, v = $('#view');
  const groups = {}; const singles = [];
  for (const m of d.markets.filter((x) => x.status !== 'settled' && x.status !== 'void')) (m.group ? (groups[m.group] ||= []).push(m) : singles.push(m));
  const settled = d.markets.filter((x) => x.status === 'settled' || x.status === 'void');
  const sel = d.markets.find((m) => m.id === T.id);
  const keepAmount = soft ? $('#amt')?.value : null;
  if (c.image) IMG.set(c.mint, c.image);
  v.innerHTML = `<div class="wrap2"><div>
    <div class="coinbanner${soft ? '' : ' rv'}">${c.image ? `<div class="bgimg" style="background-image:url('${esc(c.image)}')"></div>` : ''}
    <div class="coinhead">${av(c, true)}<div><h1>${sym(c)}</h1>
      <div class="meta"><span>${esc(c.name || '')}</span>${c.major ? '<span>price: <b>Pyth + 3 exchanges</b></span>' : `<span class="mono">${short(c.mint)}</span><span>${c.stage === 'curve' ? `pump.fun curve · <b>${Math.round((c.progress || 0) * 100)}% full</b>` : 'trading on a DEX'}</span>`}${d.tier ? `<span>tier · <b>${esc(d.tier.name)}</b></span>` : ''}${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener" class="acc">chart ↗</a>` : ''}</div></div>
      ${c.eligible ? `<div class="ls"><button class="lsb long" data-dir="long">Long ${sym(c)}</button><button class="lsb short" data-dir="short">Short ${sym(c)}</button>${d.perp ? `<a class="lsb perp" href="/perps/${c.mint}" data-link>Perp up to ${d.perp.maxLev}x</a>` : ''}</div>` : ''}</div>
    ${c.major
      ? `<div class="stats4"><div><small>Price</small><b>${px(c.price)}</b></div><div><small>1h</small><b>${chg(c.ch1)}</b></div><div><small>24h</small><b>${chg(c.ch24)}</b></div><div><small>Market cap</small><b>${usd(c.mc)}</b></div></div></div>`
      : `<div class="stats4"><div><small>Market cap</small><b>${usd(c.mc)}</b></div><div><small>1h</small><b>${chg(c.ch1)}</b></div><div><small>Holders</small><b>${c.holders != null ? c.holders.toLocaleString() : '—'}</b></div><div><small>Liquidity</small><b>${usd(c.liq)}</b></div></div></div>`}
    <div class="chart${soft ? ' soft' : ''}"><div class="tp"><span>${c.major ? 'Price · median of Pyth on Solana, Coinbase, Kraken, OKX · every 20s' : 'Market cap · read from chain every 20s'}</span><span class="mono">${val(c)}</span></div>${chart(d.history, sel, c.major ? px : usd)}</div>
    ${!c.eligible && !singles.length && !Object.keys(groups).length ? `<h3 class="sec">Not listed yet</h3><p class="mute">This coin does not pass the listing rules for its size yet, so there are no markets on it. See what it is missing on the right.</p>`
      : !c.eligible ? `<p class="mute" style="margin-top:22px">This coin no longer meets the listing rules for its size, so no new markets open on it. The markets below keep trading until they settle.</p>` : ''}
    ${singles.length || Object.keys(groups).length ? `<h3 class="sec">Markets on ${sym(c)}</h3>` : ''}
    ${Object.values(groups).map((g) => `<div class="ladder"><div class="lh"><b>${esc(g[0].groupTitle)}</b><span class="mute">closes in ${left(g[0].closesAt)}</span></div>${g.sort((a, b) => a.params.strike - b.params.strike).map(mk).join('')}</div>`).join('')}
    ${singles.map(mk).join('')}
    ${settled.length ? `<h3 class="sec">Settled</h3>${settled.slice(0, 12).map(mk).join('')}` : ''}
  </div><aside class="side">
    ${sel ? tradeCard(sel) : ''}
    ${sel ? `<div class="card rule"><div class="k">How it settles</div><p>${esc(sel.rule)}</p><p class="dim" style="font-size:12.5px">Max payout on this market: ${money(sel.cap)}. The cap is set from the coin's liquidity so pushing the price to win costs more than the market pays.</p></div>` : ''}
    <div class="card checks"><div class="k" style="margin-bottom:8px">Listing rules${d.tier ? ' · ' + esc(d.tier.name) : ''}</div>${(c.checks || []).map((x) => `<div><span>${esc(x.label)}<br><span class="dim" style="font-size:12px">needs ${esc(x.need)}</span></span><i class="${x.ok ? 'ok' : 'bad'}">${esc(x.have)}</i></div>`).join('')}</div>
    ${d.trades.length ? `<div class="card feed"><div class="k" style="margin-bottom:6px">Live trades</div>${d.trades.slice(0, 8).map((t) => `<div><span><b>${short(t.wallet)}</b> ${t.action === 'buy' ? 'bought' : 'sold'} ${t.side === 'yes' ? 'Yes' : 'No'}</span><span class="mono">${money(t.usd)}</span></div>`).join('')}</div>` : ''}
  </aside></div>`;
  v.querySelectorAll('.mk[data-id]').forEach((el) => el.onclick = (e) => { if (el.classList.contains('done')) return; T.id = el.dataset.id; const b = e.target.closest('button[data-side]'); if (b) T.side = b.dataset.side; paintCoin(d); });
  // Long / Short: jump to the plainest market for that direction (up-or-down first, then a target or a drop)
  v.querySelectorAll('[data-dir]').forEach((b) => b.onclick = () => {
    const open = d.markets.filter((m) => m.status === 'open'), want = b.dataset.dir;
    const pick = open.find((m) => m.kind === 'updown') || open.find((m) => m.kind === (want === 'long' ? 'touch' : 'drop')) || open.find((m) => dirOf(m, 'yes'));
    if (!pick) return toast('No open markets on this coin right now.');
    T.id = pick.id; T.side = dirOf(pick, 'yes') === want ? 'yes' : 'no'; T.action = 'buy'; paintCoin(d);
    $('.side')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  if (sel) wireTrade(sel, keepAmount);
}
const mk = (m) => {
  const done = m.status === 'settled' || m.status === 'void';
  return `<div class="mk${m.id === T.id ? ' on' : ''}${done ? ' done' : ''}" data-id="${m.id}">
  <div class="q">${esc(m.question)}<small>${done ? esc(m.note || 'settled') : `${m.status === 'open' ? `closes in ${cd(m.closesAt)}` : 'trading closed, settling'} · ${usd(m.volume)} traded · ${esc(m.detail || '')}`}</small></div>
  <div class="pct ${m.yes >= 0.5 ? 'up' : ''}${done ? '' : flash(m)}">${done ? '' : pct(m.yes)}${done ? '' : moved(m, '<small>chance</small>')}</div>
  ${done ? `<div class="res ${m.result}">${m.result === 'void' ? 'Void, refunded' : 'Settled ' + m.result.toUpperCase()}</div>` : `<div class="yn"><button class="y" data-side="yes">Yes ${cents(m.yes)}</button><button class="n" data-side="no">No ${cents(1 - m.yes)}</button></div>`}${done ? '' : bar(m.yes)}</div>`;
};
// which way a position bets: Yes on an "up" question is a long, Yes on a "falls below" question is a short
const UP_KINDS = new Set(['touch', 'close', 'updown', 'flip']);
function dirOf(m, side) {
  if (!m) return null;
  const yesDir = UP_KINDS.has(m.kind) ? 'long' : m.kind === 'drop' ? 'short' : null;
  if (!yesDir) return null;
  return side === 'yes' ? yesDir : yesDir === 'long' ? 'short' : 'long';
}
function dirText(m, side) {
  const dir = dirOf(m, side); if (!dir) return '';
  const s = `${/^[A-Z]{2,6}$/.test(m.mint) ? '' : '$'}${esc(m.symbol)}`;
  const win = { updown: ['ends higher than it started', 'ends lower than it started'], touch: ['reaches the target', 'never reaches the target'], close: ['is above the line at the deadline', 'is below the line at the deadline'], flip: ['passes its rival', 'stays behind its rival'], drop: ['stays above the line', 'falls below the line'] }[m.kind];
  const why = win ? win[dir === 'long' ? 0 : 1] : '';
  return `<div class="dirtag ${dir}">You are <b>${dir === 'long' ? 'long' : 'shorting'}</b> ${s}: you win if it ${why}. The most you can lose is what you put in.</div>`;
}
function chart(hist, m, fmt = usd) {
  if (!hist || hist.length < 2) return '<div class="mute" style="padding:40px 0;text-align:center">Collecting price history…</div>';
  const W = 760, H = 170, xs = hist.map((h) => h[0]), ys = hist.map((h) => h[1]);
  const target = m?.params?.target || m?.params?.strike;
  // pad by the data's own range so a 1% move on BTC is as visible as a 30% move on a memecoin
  const mn = Math.min(...ys, target || Infinity), mx = Math.max(...ys, target || 0), pad = Math.max((mx - mn) * 0.15, mx * 0.002);
  const lo = mn - pad, hi = mx + pad;
  const X = (t) => ((t - xs[0]) / (xs[xs.length - 1] - xs[0] || 1)) * W, Y = (v) => H - ((v - lo) / (hi - lo || 1)) * H;
  const d = hist.map((h, i) => `${i ? 'L' : 'M'}${X(h[0]).toFixed(1)} ${Y(h[1]).toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${W} ${H + 4}" width="100%" height="${H}" preserveAspectRatio="none"><defs><linearGradient id="g" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#e6c27a" stop-opacity=".22"/><stop offset="1" stop-color="#e6c27a" stop-opacity="0"/></linearGradient></defs>
  ${target ? `<line x1="0" x2="${W}" y1="${Y(target)}" y2="${Y(target)}" stroke="rgba(143,214,168,.5)" stroke-dasharray="4 6" vector-effect="non-scaling-stroke"/><text x="${W - 4}" y="${Y(target) - 6}" fill="#8fd6a8" font-size="12" text-anchor="end" font-family="JetBrains Mono">${fmt(target)}</text>` : ''}
  <path d="${d} L${W} ${H} L0 ${H}Z" fill="url(#g)"/><path class="ln" d="${d}" fill="none" stroke="#e6c27a" stroke-width="2" vector-effect="non-scaling-stroke"/>
  <circle cx="${X(xs[xs.length - 1]).toFixed(1)}" cy="${Y(ys[ys.length - 1]).toFixed(1)}" r="4" fill="#e6c27a"><animate attributeName="r" values="3;6;3" dur="2s" repeatCount="indefinite"/></circle></svg>`;
}
function tradeCard(m) {
  const pos = S.me?.positions?.find((p) => p.market.id === m.id);
  if (m.status !== 'open') return `<div class="card"><div class="k">This market</div><h4>${esc(m.question)}</h4><p class="mute">${m.status === 'closed' ? 'Trading has closed. It settles automatically at the deadline.' : m.result === 'void' ? 'Voided. Shares are refunded at the last price.' : `Settled ${m.result.toUpperCase()}. ${esc(m.note || '')}`}</p>${pos?.claimable ? `<button class="go y" id="claim">Collect ${money(pos.value)}</button>` : ''}</div>`;
  return `<div class="card"><div class="k">Your trade · closes in ${cd(m.closesAt)}</div><h4>${esc(m.question)}</h4>
    <div class="odds"><b class="${m.yes >= 0.5 ? 'up' : ''}">${pct(m.yes)}</b><span>chance of yes</span></div>${bar(m.yes)}
    <div class="bs"><button data-a="buy" class="${T.action === 'buy' ? 'on' : ''}">Buy</button><button data-a="sell" class="${T.action === 'sell' ? 'on' : ''}">Sell</button></div>
    <div class="seg"><button class="y ${T.side === 'yes' ? 'on' : ''}" data-s="yes">Yes ${cents(m.yes)}${dirOf(m, 'yes') ? `<small>${dirOf(m, 'yes')}</small>` : ''}</button><button class="n ${T.side === 'no' ? 'on' : ''}" data-s="no">No ${cents(1 - m.yes)}${dirOf(m, 'no') ? `<small>${dirOf(m, 'no')}</small>` : ''}</button></div>
    ${dirText(m, T.side)}
    <div class="field"><span class="mute">${T.action === 'buy' ? 'Amount' : 'Shares'}</span><input id="amt" inputmode="decimal" value="${T.amount}"></div>
    <div class="chips">${T.action === 'buy' ? '<button data-v="10">$10</button><button data-v="25">$25</button><button data-v="100">$100</button>' : ''}<button data-v="max">Max</button></div>
    <div class="rows" id="qrows"><div><span>…</span><b></b></div></div>
    <button class="go ${T.side === 'yes' ? 'y' : 'n'}" id="goT">${S.wallet ? `${T.action === 'buy' ? 'Buy' : 'Sell'} ${T.side === 'yes' ? 'Yes' : 'No'}` : 'Connect wallet to trade'}</button>
    ${pos ? `<div class="fine">You hold ${pos.yes > 0 ? `${pos.yes.toFixed(2)} Yes` : ''}${pos.yes > 0 && pos.no > 0 ? ' and ' : ''}${pos.no > 0 ? `${pos.no.toFixed(2)} No` : ''}, worth ${money(pos.value)} now.</div>` : ''}
    <div class="fine">Each share pays $1 if you are right and $0 if not. 1% fee. Sell any time before it closes.${S.onchain ? '' : ' Beta uses a practice balance.'}</div></div>`;
}
let qT;
function wireTrade(m, keep) {
  const card = $('.side .card'); if (!card) return;
  if ($('#claim')) $('#claim').onclick = () => collect(m);
  if (m.status !== 'open') return;
  const amt = $('#amt'); if (keep != null) amt.value = keep;
  card.querySelectorAll('[data-a]').forEach((b) => b.onclick = () => { T.action = b.dataset.a; T.amount = T.action === 'buy' ? 25 : 10; paintCoinAgain(); });
  card.querySelectorAll('[data-s]').forEach((b) => b.onclick = () => { T.side = b.dataset.s; paintCoinAgain(); });
  card.querySelectorAll('[data-v]').forEach((b) => b.onclick = () => {
    if (b.dataset.v === 'max') { const pos = S.me?.positions?.find((p) => p.market.id === m.id); amt.value = T.action === 'buy' ? Math.floor(S.me?.balance || 0) : (pos ? Math.floor(pos[T.side] * 100) / 100 : 0); }
    else amt.value = b.dataset.v;
    T.amount = amt.value; doQuote(m);
  });
  amt.oninput = () => { T.amount = amt.value; clearTimeout(qT); qT = setTimeout(() => doQuote(m), 250); };
  $('#goT').onclick = () => S.wallet ? place(m) : connect();
  doQuote(m);
}
let lastCoin = null;
function paintCoinAgain() { const mint = location.pathname.split('/')[2]; api('/coin/' + mint).then((d) => paintCoin(d)); }
async function doQuote(m) {
  const n = Number($('#amt')?.value); const rows = $('#qrows'); if (!rows) return;
  if (!(n > 0)) { rows.innerHTML = '<div><span>Enter an amount</span><b></b></div>'; return; }
  try {
    const q = await api('/quote', { id: m.id, side: T.side, action: T.action, amount: n });
    rows.innerHTML = T.action === 'buy'
      ? `<div><span>Shares</span><b>${q.shares.toFixed(2)}</b></div><div><span>Avg price</span><b>${cents(q.avg)}</b></div><div><span>Odds after</span><b>${pct(q.pAfter)} yes</b></div><div class="win"><span>Pays if right</span><b>${money(q.payout)}</b></div>${q.overCap ? `<div><span class="dn">Over this market's cap</span><b class="dn">max ${money(q.room * q.avg)}</b></div>` : ''}`
      : `<div><span>You get</span><b>${money(q.usd)}</b></div><div><span>Avg price</span><b>${cents(q.avg)}</b></div><div><span>Odds after</span><b>${pct(q.pAfter)} yes</b></div>`;
  } catch (e) { rows.innerHTML = `<div><span class="dn">${esc(e.message)}</span><b></b></div>`; }
}
async function place(m) {
  const n = Number($('#amt').value), btn = $('#goT'); btn.disabled = true; btn.textContent = 'Working…';
  try {
    const r = await api('/trade', { id: m.id, side: T.side, action: T.action, amount: n, wallet: S.wallet });
    if (!r.paper) { btn.textContent = 'Approve in your wallet…'; await signAndSend('/trade/send', r.quoteId, r.tx); }
    toast(`${T.action === 'buy' ? 'Bought' : 'Sold'} ${T.side === 'yes' ? 'Yes' : 'No'}${r.paper ? ' (practice)' : ''}.`);
    await refreshMe(); paintCoinAgain();
  } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = 'Try again'; }
}
async function collect(m) {
  try { const r = await api('/redeem', { id: m.id, wallet: S.wallet }); if (r.quoteId) await signAndSend('/redeem/send', r.quoteId, r.tx); toast(`Collected ${money(r.paid ?? r.owed)}.`); await refreshMe(); route(); } catch (e) { toast(e.message); }
}

// ---------- portfolio ----------
async function portfolio() {
  const v = $('#view');
  if (!S.wallet) { v.innerHTML = `<div class="empty">Connect a wallet to see your positions.<br><br><button class="btn pri" id="c2">Connect wallet</button></div>`; $('#c2').onclick = connect; return; }
  await refreshMe(); const me = S.me;
  const open = me.positions.filter((p) => p.market.status !== 'settled'), done = me.positions.filter((p) => p.market.status === 'settled');
  const val = open.reduce((s, p) => s + p.value, 0);
  const pz = await api('/perps/me/' + me.wallet).catch(() => ({ open: [], closed: [] }));
  const pzVal = pz.open.reduce((s, p) => s + Math.max(0, p.equity), 0), pzPnl = pz.open.reduce((s, p) => s + p.pnl - p.funding, 0);
  v.innerHTML = `<div class="hero" style="grid-template-columns:1fr 1.4fr"><div><div class="k">Portfolio</div><h1 class="serif" style="margin-top:10px">${short(me.wallet)}</h1></div>
    <div class="stats"><div><small>${me.onchain ? 'USDC (devnet)' : 'Practice balance'}</small><b>${money(me.balance)}</b></div><div><small>Market positions</small><b>${money(val)}</b></div><div><small>Perp margin</small><b>${money(pzVal)}</b></div><div><small>Unique human</small><b>${me.human ? 'Verified' : '—'}</b></div></div></div>
    ${pz.open.length ? `<h3 class="sec">Perps <small>${signed(pzPnl)} open PnL</small></h3><table class="t"><tr><th>Market</th><th class="r">Size</th><th class="r">Entry / mark</th><th class="r">Liq. price</th><th class="r">PnL</th><th></th></tr>${pz.open.map((p) => `<tr><td><b>${p.major ? '' : '$'}${esc(p.symbol)}</b> <span class="${p.side === 'long' ? 'up' : 'dn'}">${p.side} ${p.lev}x</span></td><td class="r mono">${money(p.size)}</td><td class="r mono">${px(p.entry)} / ${px(p.mark)}</td><td class="r mono dn">${px(p.liq)}</td><td class="r mono">${signed(p.pnl - p.funding)}</td><td class="r"><a class="btn sm" href="/perps/${p.mint}" data-link>Manage</a></td></tr>`).join('')}</table>` : ''}
    ${!me.human && S.worldAppId ? `<div class="card" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><div><b>Verify you are a unique human</b><div class="mute" style="font-size:13px;margin-top:4px">With World ID. Verified wallets get a badge on the leaderboard, and one World ID can back only one wallet.</div></div><button class="btn pri" id="worldB">Verify with World ID</button></div>` : ''}
    <h3 class="sec">Open</h3>${open.length ? table(open) : '<div class="empty">No open positions. Pick a market on the home page.</div>'}
    ${done.length ? `<h3 class="sec">Settled</h3>${table(done, true)}` : ''}`;
  v.querySelectorAll('[data-claim]').forEach((b) => b.onclick = () => collect({ id: b.dataset.claim }));
  if ($('#worldB')) $('#worldB').onclick = verifyHuman;
}
// World ID through IDKit (standalone build); the proof is checked server side with World's verifier
async function verifyHuman() {
  if (!window.IDKit) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://unpkg.com/@worldcoin/idkit-standalone@1/build/index.global.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); }).catch(() => toast('Could not load World ID.'));
  if (!window.IDKit) return;
  IDKit.init({ app_id: S.worldAppId, action: S.worldAction, signal: S.wallet, verification_level: 'device',
    handleVerify: async (proof) => { await api('/human', { wallet: S.wallet, proof }); },
    onSuccess: () => { toast('Verified as a unique human.'); portfolio(); } });
  IDKit.open();
}
const table = (rows, done) => `<table class="t"><tr><th>Market</th><th>Position</th><th class="r">Cost</th><th class="r">${done ? 'Result' : 'Worth now'}</th><th></th></tr>${rows.map((p) => `<tr>
  <td><a href="/coin/${p.market.mint}?m=${p.market.id}" data-link><b>$${esc(p.market.symbol)}</b> · ${esc(p.market.question)}</a></td>
  <td class="mono">${p.yes > 0 ? `${p.yes.toFixed(2)} Yes ` : ''}${p.no > 0 ? `${p.no.toFixed(2)} No` : ''}${p.yes <= 0 && p.no <= 0 ? '<span class="mute">collected</span>' : ''}</td>
  <td class="r mono">${money(p.cost)}</td><td class="r mono">${done ? `<span class="res ${p.market.result}">${p.market.result.toUpperCase()}</span>` : money(p.value)}</td>
  <td class="r">${p.claimable ? `<button class="btn sm pri" data-claim="${p.market.id}">Collect ${money(p.value)}</button>` : ''}</td></tr>`).join('')}</table>`;

// ---------- leaders ----------
async function leaders() {
  const v = $('#view'); const l = await api('/leaders').catch(() => []);
  v.innerHTML = `<div class="k">Leaderboard</div><h1 class="serif" style="margin:10px 0 24px">Who called it.</h1>
  ${l.length ? `<table class="t"><tr><th>#</th><th>Wallet</th><th class="r">Markets</th><th class="r">Profit</th></tr>${l.map((x, i) => `<tr><td class="mono">${i + 1}</td><td class="mono">${short(x.wallet)}${x.human ? ' <span class="badge" style="margin-left:6px">human</span>' : ''}</td><td class="r mono">${x.markets}</td><td class="r mono ${x.pnl >= 0 ? 'up' : 'dn'}">${x.pnl >= 0 ? '+' : ''}${money(x.pnl)}</td></tr>`).join('')}</table>` : '<div class="empty">No trades yet.</div>'}`;
}

// ---------- how it works ----------
async function how() {
  const v = $('#view'); const r = await api('/requirements');
  const qs = { curve: ['Graduates to PumpSwap in the next hour?', 'Hits the next milestone in the next hour?', 'Dev sells before it graduates?', 'Higher in 1 hour than now?'],
    fresh: ['Hits about 2x by midnight?', 'Above a set market cap at 8 PM ET?', 'Falls 30-50% in the next 4 hours?', 'Higher in 1 hour?', 'More holders by tomorrow night?'],
    runner: ['Hits a bigger milestone before Sunday?', 'Above a level at 8 PM ET?', 'Falls below a level before Sunday?', 'Up by midnight?', 'Flips the next coin up?', 'More holders by Sunday?'],
    established: ['Friday 4 PM ladder: above each level?', 'Up by midnight?', 'Falls below a level before Sunday?', 'Flips the next coin up?'],
    blue: ['Friday 4 PM ladder: above each level?', 'Up by midnight?', 'Falls below a level before Sunday?', 'Flips the next coin up?'],
    major: ['BTC above each price at Friday 4 PM ET?', 'Above a price at 8 PM ET?', 'Up by midnight?', 'Hits a higher price before Sunday?', 'Falls below a price today or before Sunday?'] };
  const fu = (n) => n >= 1e6 ? `$${n / 1e6}M` : n >= 1e3 ? `$${n / 1e3}K` : `$${n}`;
  v.innerHTML = `<div class="k">How it works</div><h1 class="serif" style="margin:10px 0 18px">Questions that fit the coin.</h1>
  <div class="prose"><p>Every market is a yes or no question. Shares trade between 1¢ and 99¢, and the price is the crowd's odds. If you are right, each share pays <b>$1</b>.</p>
  <p>A coin's size decides what it gets asked. Only coins that have migrated off the pump.fun curve get listed. A coin that just migrated can double in a day, so it gets today questions. A $300M coin moves a few percent a day, so it gets Kalshi-style Friday ladders. Opening odds come from a study of ${r.model.fromStudy ? 'about 600 live Solana memecoin pools' : 'live Solana memecoins'}: how often coins of each size hit 1.25x, 2x or 5x within hours, how often they halve, and how often they finish higher.</p>
  <p><b>Nobody decides the outcome.</b> Prices come from the chain every 20 seconds. Touch markets only count once the coin <b>stays</b> past the line for 10 straight minutes, and closing-price markets use a 10-minute average, so one wick or one big buy at the deadline cannot settle it.</p>
  <p><b>Caps keep it honest.</b> Each market can pay out only a small share of the coin's liquidity, and one wallet can hold at most a quarter of that. Moving the coin to win would cost more than the market pays.</p></div>
  <h3 class="sec">Perps</h3>
  <div class="prose"><p>Every major and the biggest memecoins also trade as <b>perpetual futures</b>: pick long or short, put in collateral, choose leverage (up to 20x on BTC and ETH, 15x on SOL, 10x on other majors, 5x on blue-chip memecoins, 3x on established ones). Profit and loss move with the price times your leverage.</p>
  <p><b>Funding</b> moves every hour from the crowded side to the other side, so a market that is mostly longs pays the shorts. <b>Liquidation</b> happens when losses eat your margin down to the maintenance level (half of the starting margin at max leverage). You can never lose more than you put in; anything left goes to the insurance fund.</p>
  <p><b>Take profit and stop loss</b> close a position automatically. Memecoin marks use the median of the last three price reads so one wick cannot liquidate anyone, and nothing is ever liquidated on a stale price. The house takes the other side of every trade, with caps on single positions and on its net exposure per market. Fee: ${'0.06%'} of size to open and to close.</p></div>
  <h3 class="sec">Tiers and listing rules</h3>
  ${r.tiers.map((t) => `<div class="tierrow"><div><b style="font-size:16px">${esc(t.name)}</b><div class="mute" style="margin-top:6px;font-size:13px">${esc(t.blurb)}</div><div class="dim" style="margin-top:10px;font-size:12.5px">${t.key === 'major' ? `Max payout per market: ${fu(t.capUsd)}` : `Max payout per market: ${fu(t.capUsd)} or ${Math.round(t.capLiq * 100)}% of liquidity, whichever is lower`}</div></div>
    <div><div class="k">Must have</div><ul>${t.key === 'major' ? '<li>A Pyth price account on Solana, plus Coinbase, Kraken and OKX prices (settles on the median)</li><li>One of the 10 biggest, most traded coins</li></ul>' : `${t.req.progress ? `<li>Bonding curve ${t.req.progress * 100}% full or more</li>` : ''}${t.req.liq ? `<li>${fu(t.req.liq)}+ liquidity</li>` : ''}<li>${t.req.ageMin >= 1440 ? t.req.ageMin / 1440 + ' days' : t.req.ageMin >= 60 ? t.req.ageMin / 60 + ' hours' : t.req.ageMin + ' minutes'} old or more</li><li>${t.req.holders.toLocaleString()}+ holders</li>${t.req.top10 ? `<li>Top 10 wallets under ${t.req.top10}%</li>` : ''}${t.req.volume24 ? `<li>${fu(t.req.volume24)}+ volume in 24h</li>` : ''}${t.req.volume1h ? `<li>${fu(t.req.volume1h)}+ volume in the last hour</li>` : ''}${t.req.organic ? `<li>Organic trading score ${t.req.organic}+ on Jupiter (filters wash trading)</li>` : ''}<li>Mint and freeze authority revoked</li></ul>`}
    <div class="k" style="margin-top:14px">Gets asked</div><ul>${(qs[t.key] || []).map((q) => `<li>${esc(q)}</li>`).join('')}</ul></div></div>`).join('')}`;
}

// ---------- perps ----------
const PZ = { mint: null, side: 'long', lev: 5, coll: 50, tab: 'open', tpsl: false, tp: '', sl: '' };
let perpTimer;
const signed = (x, f = money) => `<span class="${x >= 0 ? 'up' : 'dn'}">${x >= 0 ? '+' : '−'}${f(Math.abs(x))}</span>`;
const fr = (r) => `${r >= 0 ? '+' : ''}${(r * 100).toFixed(4)}%`;
async function perpsPage(mint) {
  clearInterval(perpTimer);
  const v = $('#view');
  if (!v.querySelector('.pz')) v.innerHTML = '<div class="grid" style="margin-top:20px"><div class="skel"></div><div class="skel"></div></div>';
  let L, M, me;
  try { L = await api('/perps'); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (!L.markets.length) { v.innerHTML = '<div class="empty">Perp markets are loading prices. Give it a few seconds.</div>'; setTimeout(() => location.pathname.startsWith('/perps') && perpsPage(mint), 4000); return; }
  PZ.mint = mint || PZ.mint || L.markets[0].mint;
  if (!L.markets.find((m) => m.mint === PZ.mint)) PZ.mint = L.markets[0].mint;
  if (mint !== PZ.mint) history.replaceState({}, '', '/perps/' + PZ.mint);
  try { M = await api('/perps/m/' + PZ.mint); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (S.wallet) { try { me = await api('/perps/me/' + S.wallet); await refreshMe(); } catch { /* */ } }
  const m = M.market;
  PZ.lev = Math.min(PZ.lev, m.maxLev);
  const keep = { coll: $('#pzColl')?.value, tp: $('#pzTp')?.value, sl: $('#pzSl')?.value };
  const mine = (me?.open || []).filter((p) => p.mint === m.mint);
  const lines = mine.flatMap((p) => [{ v: p.entry, c: '#ecebe8', t: `entry ${px(p.entry)}` }, { v: p.liq, c: '#e59a8c', t: `liq ${px(p.liq)}` }, p.tp && { v: p.tp, c: '#8fd6a8', t: `TP ${px(p.tp)}` }, p.sl && { v: p.sl, c: '#e6c27a', t: `SL ${px(p.sl)}` }].filter(Boolean));
  const totOi = m.oiLong + m.oiShort;
  v.innerHTML = `<div class="pz">
    <div class="pzbar">${L.markets.map((x) => `<a href="/perps/${x.mint}" data-link class="${x.mint === m.mint ? 'on' : ''}">${x.image ? `<img src="${esc(x.image)}" alt="">` : ''}<b>${sym(x)}</b><span class="mono">${px(x.price)}</span>${chg(x.ch24)}<i>${x.maxLev}x</i></a>`).join('')}</div>
    <div class="pzgrid"><div>
      <div class="pzhead">${av(m)}<div><h1>${sym(m)}-PERP</h1><div class="meta"><span>${esc(m.name || '')}</span><span>up to <b>${m.maxLev}x</b></span><span>${m.major ? 'price: <b>Pyth + 3 exchanges</b>' : 'mark: <b>median of last 3 reads</b>'}</span><a class="acc" href="/coin/${m.mint}" data-link>prediction markets ↗</a></div></div></div>
      <div class="stats4 pzst"><div><small>Mark price</small><b>${px(m.price)}</b></div><div><small>24h</small><b>${chg(m.ch24)}</b></div><div><small>Funding / hour</small><b class="${m.funding >= 0 ? 'dn' : 'up'}">${fr(m.funding)}</b><em>${m.funding >= 0 ? 'longs pay shorts' : 'shorts pay longs'}</em></div><div><small>Open interest</small><b>${usd(totOi)}</b><span class="oib"><i style="width:${totOi ? (m.oiLong / totOi) * 100 : 50}%"></i></span><em>${usd(m.oiLong)} long · ${usd(m.oiShort)} short</em></div></div>
      <div class="chart"><div class="tp"><span>${m.major ? 'Price · median of Pyth, Coinbase, Kraken, OKX' : 'Price · from chain'} · 24h</span><span class="mono">${px(m.price)}</span></div>${perpChart(M.history, lines)}</div>
      <div class="pztabs"><button data-tab="open" class="${PZ.tab === 'open' ? 'on' : ''}">Positions <small>${(me?.open || []).length}</small></button><button data-tab="closed" class="${PZ.tab === 'closed' ? 'on' : ''}">History <small>${(me?.closed || []).length}</small></button><button data-tab="feed" class="${PZ.tab === 'feed' ? 'on' : ''}">Live feed</button></div>
      ${perpTable(me, L.stats.feed)}
    </div>
    <aside class="side">${perpTicket(m)}
      <div class="card"><div class="k" style="margin-bottom:8px">House</div><div class="rows" style="margin-top:0"><div><span>Insurance fund</span><b>${money(L.stats.insurance)}</b></div><div><span>Perp volume</span><b>${usd(L.stats.volume)}</b></div><div><span>Open positions</span><b>${L.stats.open}</b></div><div><span>Liquidations</span><b>${L.stats.liquidations}</b></div></div>
      <p class="fine">The house takes the other side of every trade. Caps on position size and on the house's net exposure per market keep it solvent. Liquidations only run on a fresh price, never on a stale one.</p></div>
    </aside></div></div>`;
  if (keep.coll) $('#pzColl').value = keep.coll;
  if (keep.tp != null && $('#pzTp')) $('#pzTp').value = keep.tp;
  if (keep.sl != null && $('#pzSl')) $('#pzSl').value = keep.sl;
  wirePerps(m);
  perpTimer = setInterval(() => { if (location.pathname.startsWith('/perps') && !document.activeElement?.closest?.('.ticket')) perpsPage(PZ.mint); }, 10000);
}
function perpTicket(m) {
  const marks = [1, 2, 3, 5, 10, 15, 20].filter((x) => x <= m.maxLev); if (!marks.includes(m.maxLev)) marks.push(m.maxLev);
  return `<div class="card ticket"><div class="seg pzseg"><button class="y ${PZ.side === 'long' ? 'on' : ''}" data-ps="long">Long</button><button class="n ${PZ.side === 'short' ? 'on' : ''}" data-ps="short">Short</button></div>
    <div class="field"><span class="mute">Pay</span><input id="pzColl" inputmode="decimal" value="${PZ.coll}"><span class="mute" style="margin-left:6px">USDC</span></div>
    <div class="chips"><button data-pv="10">$10</button><button data-pv="50">$50</button><button data-pv="100">$100</button><button data-pv="max">Max</button></div>
    <div class="levw"><div class="levh"><span class="mute">Leverage</span><b id="pzLevV">${PZ.lev}x</b></div>
      <input type="range" id="pzLev" min="1" max="${m.maxLev}" step="1" value="${PZ.lev}" style="--f:${((PZ.lev - 1) / Math.max(1, m.maxLev - 1)) * 100}%">
      <div class="levm">${marks.map((x) => `<button data-lev="${x}">${x}x</button>`).join('')}</div></div>
    <label class="tpslt"><input type="checkbox" id="pzTpsl" ${PZ.tpsl ? 'checked' : ''}> Take profit / stop loss</label>
    ${PZ.tpsl ? `<div class="tpsl"><div class="field sm"><span class="mute">TP price</span><input id="pzTp" inputmode="decimal" placeholder="${px(m.price * (PZ.side === 'long' ? 1.05 : 0.95))}" value="${esc(PZ.tp)}"></div><div class="field sm"><span class="mute">SL price</span><input id="pzSl" inputmode="decimal" placeholder="${px(m.price * (PZ.side === 'long' ? 0.97 : 1.03))}" value="${esc(PZ.sl)}"></div></div>` : ''}
    <div class="rows" id="pzRows"><div><span>…</span><b></b></div></div>
    <button class="go ${PZ.side === 'long' ? 'y' : 'n'}" id="pzGo">${S.wallet ? `${PZ.side === 'long' ? 'Long' : 'Short'} ${sym(m)} ${PZ.lev}x` : 'Connect wallet to trade'}</button>
    <div class="fine">Profit and loss move with the price times your leverage. If losses eat your margin down to the maintenance level, the position is liquidated and you lose what you put in, never more. ${S.onchain ? '' : 'Beta uses a practice balance.'}</div></div>`;
}
let pzQ;
function wirePerps(m) {
  const v = $('#view');
  v.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => { PZ.tab = b.dataset.tab; perpsPage(PZ.mint); });
  v.querySelectorAll('[data-ps]').forEach((b) => b.onclick = () => { PZ.side = b.dataset.ps; PZ.tp = PZ.sl = ''; perpsPage(PZ.mint); });
  const coll = $('#pzColl'), lev = $('#pzLev');
  const setLev = (x) => { PZ.lev = Math.max(1, Math.min(m.maxLev, Math.round(x))); lev.value = PZ.lev; lev.style.setProperty('--f', `${((PZ.lev - 1) / Math.max(1, m.maxLev - 1)) * 100}%`); $('#pzLevV').textContent = PZ.lev + 'x'; const g = $('#pzGo'); if (S.wallet) g.textContent = `${PZ.side === 'long' ? 'Long' : 'Short'} ${sym(m)} ${PZ.lev}x`; perpQuote(m); };
  lev.oninput = () => setLev(+lev.value);
  v.querySelectorAll('[data-lev]').forEach((b) => b.onclick = () => setLev(+b.dataset.lev));
  v.querySelectorAll('[data-pv]').forEach((b) => b.onclick = () => { coll.value = b.dataset.pv === 'max' ? Math.floor(S.me?.balance || 0) : b.dataset.pv; PZ.coll = coll.value; perpQuote(m); });
  coll.oninput = () => { PZ.coll = coll.value; clearTimeout(pzQ); pzQ = setTimeout(() => perpQuote(m), 250); };
  $('#pzTpsl').onchange = (e) => { PZ.tpsl = e.target.checked; perpsPage(PZ.mint); };
  ['pzTp', 'pzSl'].forEach((id) => { const el = $('#' + id); if (el) el.oninput = () => { PZ[id === 'pzTp' ? 'tp' : 'sl'] = el.value; clearTimeout(pzQ); pzQ = setTimeout(() => perpQuote(m), 250); }; });
  $('#pzGo').onclick = () => (S.wallet ? openPerp(m) : connect());
  v.querySelectorAll('[data-close]').forEach((b) => b.onclick = () => closePerp(b.dataset.close, +b.dataset.f || 1));
  v.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => editTpSl(b.dataset.edit));
  perpQuote(m);
}
async function perpQuote(m) {
  const rows = $('#pzRows'); if (!rows) return;
  const coll = Number($('#pzColl')?.value);
  if (!(coll > 0)) { rows.innerHTML = '<div><span>Enter an amount</span><b></b></div>'; return; }
  try {
    const q = await api('/perps/quote', { mint: m.mint, side: PZ.side, collateral: coll, lev: PZ.lev });
    const d = PZ.side === 'long' ? 1 : -1, size = q.size;
    const at = (p) => (p > 0 ? size * d * (p / q.entry - 1) - q.fee * 2 : null);
    const tp = Number(PZ.tp), sl = Number(PZ.sl);
    rows.innerHTML = `<div><span>Position size</span><b>${money(size)}</b></div><div><span>Entry price</span><b>${px(q.entry)}</b></div>
      <div class="liqrow"><span>Liquidation price</span><b>${px(q.liq)} <small>${(Math.abs(q.liq / q.entry - 1) * 100).toFixed(1)}% away</small></b></div>
      <div><span>Fee to open</span><b>${money(q.fee)}</b></div><div><span>Funding / hour</span><b class="${q.funding * d >= 0 ? 'dn' : 'up'}">${q.funding * d >= 0 ? 'you pay' : 'you earn'} ${fr(Math.abs(q.funding))}</b></div>
      <div><span>If ${sym(m)} moves 5% your way</span><b class="up">+${money(size * 0.05)}</b></div>
      ${PZ.tpsl && tp > 0 ? `<div><span>At take profit</span><b>${signed(at(tp))}</b></div>` : ''}${PZ.tpsl && sl > 0 ? `<div><span>At stop loss</span><b>${signed(at(sl))}</b></div>` : ''}
      ${q.overPos ? `<div><span class="dn">Too big</span><b class="dn">max ${money(q.maxPos)} size</b></div>` : ''}${q.overNet ? `<div><span class="dn">Market too one-sided</span><b class="dn">try smaller</b></div>` : ''}`;
  } catch (e) { rows.innerHTML = `<div><span class="dn">${esc(e.message)}</span><b></b></div>`; }
}
async function openPerp(m) {
  const btn = $('#pzGo'); btn.disabled = true; btn.textContent = 'Working…';
  try {
    const body = { wallet: S.wallet, mint: m.mint, side: PZ.side, collateral: Number($('#pzColl').value), lev: PZ.lev, tp: PZ.tpsl ? PZ.tp || null : null, sl: PZ.tpsl ? PZ.sl || null : null };
    const r = await api('/perps/open', body);
    if (!r.paper) { btn.textContent = 'Approve in your wallet…'; await signAndSend('/perps/open/send', r.quoteId, r.tx); }
    toast(`Opened ${PZ.side} ${sym(m)} ${PZ.lev}x${r.paper ? ' (practice)' : ''}.`);
    PZ.tab = 'open'; PZ.tp = PZ.sl = ''; perpsPage(m.mint);
  } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = 'Try again'; }
}
async function closePerp(id, f) {
  try { const r = await api('/perps/close', { wallet: S.wallet, id, fraction: f }); toast(`Closed${f < 1 ? ' half' : ''}: ${r.pnl >= 0 ? '+' : '−'}${money(Math.abs(r.pnl))}, ${money(r.paidOut)} back.`); perpsPage(PZ.mint); } catch (e) { toast(e.message); }
}
async function editTpSl(id) {
  const row = document.querySelector(`[data-row="${id}"]`); if (!row) return;
  const ed = row.nextElementSibling; ed.hidden = !ed.hidden;
  ed.querySelector('[data-save]').onclick = async () => {
    try { await api('/perps/tpsl', { wallet: S.wallet, id, tp: ed.querySelector('.etp').value || null, sl: ed.querySelector('.esl').value || null }); toast('Take profit / stop loss saved.'); perpsPage(PZ.mint); } catch (e) { toast(e.message); }
  };
}
function perpTable(me, feed) {
  if (PZ.tab === 'feed') return `<div class="list pzfeed">${feed.length ? feed.map((f) => `<div class="lrow s"><span class="ftag ${f.type}">${{ open: 'Opened', close: 'Closed', liquidated: 'Liquidated', 'take-profit': 'Take profit', 'stop-loss': 'Stop loss' }[f.type] || f.type}</span><div class="q"><b>${esc(f.symbol)}</b> ${f.side} ${f.lev}x · ${money(f.size)}${f.pnl != null ? ` · ${signed(f.pnl)}` : ''}<div class="dim" style="font-size:11.5px;margin-top:3px">${short(f.wallet)} · ${ago(f.at)}</div></div><span></span></div>`).join('') : '<div class="empty" style="border:0">No perp trades yet. Be the first.</div>'}</div>`;
  if (!S.wallet) return `<div class="empty">Connect a wallet to see your positions.</div>`;
  if (PZ.tab === 'closed') return (me?.closed || []).length ? `<table class="t"><tr><th>Market</th><th>Side</th><th class="r">Size</th><th class="r">Entry → exit</th><th class="r">PnL</th><th class="r">How</th></tr>${me.closed.map((p) => `<tr><td><b>${p.major ? '' : '$'}${esc(p.symbol)}</b></td><td class="${p.side === 'long' ? 'up' : 'dn'}">${p.side} ${p.lev}x</td><td class="r mono">${money(p.size)}</td><td class="r mono">${px(p.entry)} → ${px(p.exit)}</td><td class="r mono">${signed(p.pnl)}</td><td class="r"><span class="ftag ${p.reason}">${{ manual: 'Closed', liquidated: 'Liquidated', 'take-profit': 'Take profit', 'stop-loss': 'Stop loss' }[p.reason] || p.reason}</span></td></tr>`).join('')}</table>` : '<div class="empty">No closed positions yet.</div>';
  const open = me?.open || [];
  if (!open.length) return '<div class="empty">No open positions. Pick a side on the right.</div>';
  return `<table class="t pzt"><tr><th>Market</th><th class="r">Size</th><th class="r">Entry / mark</th><th class="r">Liq. price</th><th class="r">PnL</th><th class="r">TP / SL</th><th></th></tr>${open.map((p) => `<tr data-row="${p.id}">
    <td><a href="/perps/${p.mint}" data-link><b>${p.major ? '' : '$'}${esc(p.symbol)}</b></a> <span class="${p.side === 'long' ? 'up' : 'dn'}">${p.side} ${p.lev}x</span><div class="dim" style="font-size:11.5px">margin ${money(p.equity)}${p.marginRatio > 0.6 ? ' · <span class="dn">near liquidation</span>' : ''}</div></td>
    <td class="r mono">${money(p.size)}</td><td class="r mono">${px(p.entry)}<div class="dim">${px(p.mark)}</div></td><td class="r mono dn">${p.liq ? px(p.liq) : '—'}</td>
    <td class="r mono">${signed(p.pnl - p.funding)}<div class="dim">${(p.roe * 100).toFixed(1)}% · funding ${p.funding >= 0 ? '−' : '+'}${money(Math.abs(p.funding))}</div></td>
    <td class="r mono">${p.tp ? px(p.tp) : '—'} / ${p.sl ? px(p.sl) : '—'}<div><button class="lnk" data-edit="${p.id}">edit</button></div></td>
    <td class="r"><div class="cbtn"><button class="btn sm" data-close="${p.id}" data-f="0.5">Close half</button><button class="btn sm pri" data-close="${p.id}">Close</button></div></td></tr>
    <tr class="edrow" hidden><td colspan="7"><div class="edit"><span class="mute">Take profit</span><input class="etp" inputmode="decimal" value="${p.tp ?? ''}"><span class="mute">Stop loss</span><input class="esl" inputmode="decimal" value="${p.sl ?? ''}"><button class="btn sm pri" data-save>Save</button><span class="dim">Leave blank to remove.</span></div></td></tr>`).join('')}</table>`;
}
const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`; };
function perpChart(hist, lines) {
  if (!hist || hist.length < 2) return '<div class="mute" style="padding:40px 0;text-align:center">Collecting price history…</div>';
  const W = 760, H = 220, xs = hist.map((h) => h[0]), ys = hist.map((h) => h[1]);
  const vis = lines.filter((l) => l.v > 0);
  const mn = Math.min(...ys, ...vis.map((l) => l.v)), mx = Math.max(...ys, ...vis.map((l) => l.v)), pad = Math.max((mx - mn) * 0.12, mx * 0.002);
  const lo = mn - pad, hi = mx + pad;
  const X = (t) => ((t - xs[0]) / (xs[xs.length - 1] - xs[0] || 1)) * W, Y = (v) => H - ((v - lo) / (hi - lo || 1)) * H;
  const d = hist.map((h, i) => `${i ? 'L' : 'M'}${X(h[0]).toFixed(1)} ${Y(h[1]).toFixed(1)}`).join(' ');
  const upDay = ys[ys.length - 1] >= ys[0], col = upDay ? '#8fd6a8' : '#e59a8c';
  return `<svg class="spark" viewBox="0 0 ${W} ${H + 4}" width="100%" height="${H}" preserveAspectRatio="none"><defs><linearGradient id="pg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".2"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
    ${[0.25, 0.5, 0.75].map((k) => `<line x1="0" x2="${W}" y1="${H * k}" y2="${H * k}" stroke="rgba(255,255,255,.05)" vector-effect="non-scaling-stroke"/>`).join('')}
    ${vis.map((l) => `<line x1="0" x2="${W}" y1="${Y(l.v)}" y2="${Y(l.v)}" stroke="${l.c}" stroke-opacity=".6" stroke-dasharray="4 6" vector-effect="non-scaling-stroke"/><text x="6" y="${Y(l.v) - 5}" fill="${l.c}" font-size="11" font-family="JetBrains Mono">${l.t}</text>`).join('')}
    <path d="${d} L${W} ${H} L0 ${H}Z" fill="url(#pg)"/><path d="${d}" fill="none" stroke="${col}" stroke-width="2" vector-effect="non-scaling-stroke"/>
    <circle cx="${X(xs[xs.length - 1]).toFixed(1)}" cy="${Y(ys[ys.length - 1]).toFixed(1)}" r="4" fill="${col}"><animate attributeName="r" values="3;6;3" dur="2s" repeatCount="indefinite"/></circle></svg>`;
}

api('/status').then((s) => { S.onchain = s.onchain; S.worldAppId = s.worldAppId; S.worldAction = s.worldAction; $('#net').textContent = s.onchain ? 'Devnet · test USDC' : 'Beta · practice balance'; $('#net').className = 'badge dev'; }).catch(() => {});
route();
if (location.pathname !== '/') loadTape();
setInterval(() => { if (location.pathname !== '/') loadTape(); }, 30000);

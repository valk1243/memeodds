// Cross-section of live memecoins from Jupiter: per tier, what do liquidity, holders, top-holder share, organic score
// and price moves look like? Used to set listing rules that pass real coins and refuse junk.
import fs from 'node:fs';
const get = async (u) => { try { const j = await (await fetch(u)).json(); return Array.isArray(j) ? j : []; } catch { return []; } };
const all = new Map();
for (const u of ['toptrending/5m', 'toptrending/1h', 'toptrending/6h', 'toptrending/24h', 'toptraded/1h', 'toptraded/24h', 'toporganicscore/1h', 'toporganicscore/24h', 'recent']) {
  for (const t of await get(`https://lite-api.jup.ag/tokens/v2/${u}?limit=100`)) if (t.launchpad || (t.tags || []).includes('meme')) all.set(t.id, t);
  await new Promise((r) => setTimeout(r, 400));
}
// also pull the pools.json sample from GeckoTerminal through Jupiter (adds breadth)
if (fs.existsSync('pools.json')) {
  const ids = JSON.parse(fs.readFileSync('pools.json')).map((p) => p.base);
  for (let i = 0; i < ids.length; i += 100) { for (const t of await get(`https://lite-api.jup.ag/tokens/v2/search?query=${ids.slice(i, i + 100).join(',')}`)) if (t.launchpad || (t.tags || []).includes('meme')) all.set(t.id, t); }
}
const rows = [...all.values()].filter((t) => t.mcap > 0);
fs.writeFileSync('jup.json', JSON.stringify(rows));
const T = [['curve', (t) => t.launchpad === 'pump.fun' && !t.graduatedPool], ['<$1M', (t) => !(t.launchpad === 'pump.fun' && !t.graduatedPool) && t.mcap < 1e6], ['$1-10M', (t) => t.mcap >= 1e6 && t.mcap < 1e7], ['$10-100M', (t) => t.mcap >= 1e7 && t.mcap < 1e8], ['$100M+', (t) => t.mcap >= 1e8]];
const q = (a, p) => { const s = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const f = (x, d = 0) => (x == null ? '-' : Number(x).toFixed(d));
const out = {};
console.log(`${rows.length} memecoins`);
for (const [name, test] of T) {
  const r = rows.filter(test);
  const s = (k) => r.map(k);
  const age = s((t) => (Date.now() - Date.parse(t.firstPool?.createdAt || t.createdAt)) / 36e5);
  out[name] = { n: r.length };
  console.log(`\n== ${name}: ${r.length}`);
  for (const [lab, fn, d] of [['liq $K', (t) => t.liquidity / 1e3, 0], ['liq/mc %', (t) => (t.liquidity / t.mcap) * 100, 1], ['holders', (t) => t.holderCount, 0], ['top holders %', (t) => t.audit?.topHoldersPercentage, 1], ['organic', (t) => t.organicScore, 0], ['vol24 $K', (t) => ((t.stats24h?.buyVolume || 0) + (t.stats24h?.sellVolume || 0)) / 1e3, 0], ['vol1h $K', (t) => ((t.stats1h?.buyVolume || 0) + (t.stats1h?.sellVolume || 0)) / 1e3, 1], ['|1h chg| %', (t) => Math.abs(t.stats1h?.priceChange || 0), 1], ['24h chg %', (t) => t.stats24h?.priceChange, 0], ['age h', null, 0]]) {
    const a = fn ? s(fn) : age;
    const qs = [0.1, 0.25, 0.5, 0.75, 0.9].map((p) => q(a, p));
    out[name][lab] = qs;
    console.log(`  ${lab.padEnd(14)} p10 ${f(qs[0], d).padStart(8)}  p25 ${f(qs[1], d).padStart(8)}  p50 ${f(qs[2], d).padStart(8)}  p75 ${f(qs[3], d).padStart(8)}  p90 ${f(qs[4], d).padStart(8)}`);
  }
  const auth = r.filter((t) => t.audit && !(t.audit.mintAuthorityDisabled && t.audit.freezeAuthorityDisabled)).length;
  console.log(`  authority not revoked: ${auth}/${r.length}`);
}
fs.writeFileSync('jup-stats.json', JSON.stringify(out, null, 1));

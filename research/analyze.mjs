// Turn the sample into per-tier numbers: how big moves are, how often coins hit multiples or halve, liquidity ratios.
import fs from 'node:fs';
const pools = JSON.parse(fs.readFileSync('pools.json'));
const candles = JSON.parse(fs.readFileSync('candles.json'));
const holders = fs.existsSync('holders.json') ? JSON.parse(fs.readFileSync('holders.json')) : {};
const T = [['curve <$100K', 0, 1e5], ['$100K-1M', 1e5, 1e6], ['$1M-10M', 1e6, 1e7], ['$10M-100M', 1e7, 1e8], ['$100M+', 1e8, 1e13]];
const q = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const f = (x, d = 2) => (x == null || !isFinite(x) ? '-' : Number(x).toFixed(d));
const tierOf = (mc) => T.findIndex(([, lo, hi]) => mc >= lo && mc < hi);
const out = { tiers: [] };

for (const [name, lo, hi] of T) {
  const ps = pools.filter((p) => p.mc >= lo && p.mc < hi && p.liq > 0);
  const age = ps.map((p) => (Date.now() - Date.parse(p.created)) / 36e5);
  const liqR = ps.map((p) => p.liq / p.mc), volR = ps.map((p) => p.vol24 / p.mc);
  const ch1 = ps.map((p) => Math.abs(Number(p.ch?.h1 || 0))), ch24 = ps.map((p) => Number(p.ch?.h24 || 0));
  // candle stats
  const hourStats = { n: 0, sd: [], hit: {}, half: {}, up: {} };
  const H = [1, 4, 12, 24], K = [1.1, 1.25, 1.5, 2, 3, 5];
  for (const h of H) { hourStats.hit[h] = {}; for (const k of K) hourStats.hit[h][k] = [0, 0]; hourStats.half[h] = [0, 0]; hourStats.up[h] = [0, 0]; }
  const m5 = { hit: {}, sd: [] }; const K5 = [1.1, 1.2, 1.5, 2]; for (const k of K5) m5.hit[k] = [0, 0];
  const hold = { n: 0, hold10: 0 }; // when 5m high touches +50% of 1h-ago, how often 2 consecutive 5m closes stay above it
  const hs = [];
  for (const p of ps) {
    const c = candles[p.base]; if (!c) continue;
    if (holders[p.base] != null) hs.push(holders[p.base].count ?? holders[p.base]);
    const hr = [...c.hour].reverse(); // oldest first: [t,o,h,l,c,v]
    if (hr.length > 30) {
      hourStats.n++;
      const r = []; for (let i = 1; i < hr.length; i++) if (hr[i - 1][4] > 0 && hr[i][4] > 0) r.push(Math.log(hr[i][4] / hr[i - 1][4]));
      const mu = r.reduce((s, x) => s + x, 0) / r.length; hourStats.sd.push(Math.sqrt(r.reduce((s, x) => s + (x - mu) ** 2, 0) / r.length));
      for (let i = 0; i < hr.length; i++) {
        const base = hr[i][4]; if (!(base > 0)) continue;
        for (const h of H) {
          if (i + h >= hr.length) continue;
          let mx = 0, mn = Infinity; for (let j = i + 1; j <= i + h; j++) { mx = Math.max(mx, hr[j][2]); mn = Math.min(mn, hr[j][3]); }
          for (const k of K) { hourStats.hit[h][k][1]++; if (mx >= base * k) hourStats.hit[h][k][0]++; }
          hourStats.half[h][1]++; if (mn <= base * 0.5) hourStats.half[h][0]++;
          hourStats.up[h][1]++; if (hr[i + h][4] > base) hourStats.up[h][0]++;
        }
      }
    }
    const fm = [...c.m5].reverse();
    if (fm.length > 60) {
      for (let i = 0; i + 12 < fm.length; i++) {
        const base = fm[i][4]; if (!(base > 0)) continue;
        let mx = 0; for (let j = i + 1; j <= i + 12; j++) mx = Math.max(mx, fm[j][2]);
        for (const k of K5) { m5.hit[k][1]++; if (mx >= base * k) m5.hit[k][0]++; }
        // touch vs hold: touch +20% within the hour, and two consecutive 5m CLOSES at/above it
        if (mx >= base * 1.2) { hold.n++; let ok = false; for (let j = i + 1; j < i + 12; j++) if (fm[j][4] >= base * 1.2 && fm[j + 1][4] >= base * 1.2) ok = true; if (ok) hold.hold10++; }
      }
    }
  }
  const pr = (a) => (a[1] ? a[0] / a[1] : null);
  const t = {
    name, pools: ps.length, withCandles: hourStats.n,
    mcMedian: q(ps.map((p) => p.mc), 0.5), liqToMc: [q(liqR, 0.25), q(liqR, 0.5), q(liqR, 0.75)], liqMedian: q(ps.map((p) => p.liq), 0.5),
    volToMc: [q(volR, 0.25), q(volR, 0.5), q(volR, 0.75)], ageHours: [q(age, 0.25), q(age, 0.5), q(age, 0.75)],
    absCh1: [q(ch1, 0.5), q(ch1, 0.9)], ch24: [q(ch24, 0.1), q(ch24, 0.5), q(ch24, 0.9)],
    hourlySd: q(hourStats.sd, 0.5),
    hit: Object.fromEntries(H.map((h) => [h, Object.fromEntries(K.map((k) => [k, pr(hourStats.hit[h][k])]))])),
    halve: Object.fromEntries(H.map((h) => [h, pr(hourStats.half[h])])),
    up: Object.fromEntries(H.map((h) => [h, pr(hourStats.up[h])])),
    hit1hFrom5m: Object.fromEntries(K5.map((k) => [k, pr(m5.hit[k])])),
    touchThenHold: hold.n ? hold.hold10 / hold.n : null,
    holders: [q(hs, 0.25), q(hs, 0.5), q(hs, 0.75)], dexes: Object.entries(ps.reduce((m, p) => ((m[p.dex] = (m[p.dex] || 0) + 1), m), {})).sort((a, b) => b[1] - a[1]).slice(0, 5),
  };
  out.tiers.push(t);
  console.log(`\n== ${name}: ${t.pools} pools (${t.withCandles} with 7d candles), median mc $${f(t.mcMedian / 1e3, 0)}K, liq ${f(t.liqMedian / 1e3, 0)}K`);
  console.log(` liq/mc q25/50/75 ${t.liqToMc.map((x) => f(x, 3)).join(' ')} | vol24/mc ${t.volToMc.map((x) => f(x, 2)).join(' ')} | age h ${t.ageHours.map((x) => f(x, 0)).join(' ')}`);
  console.log(` |1h chg| med/p90 ${t.absCh1.map((x) => f(x, 1)).join(' ')}% | 24h chg p10/50/90 ${t.ch24.map((x) => f(x, 0)).join(' ')}% | hourly sd ${f(t.hourlySd, 3)}`);
  for (const h of H) console.log(` ${h}h: P(hit x)`, K.map((k) => `${k}x=${f(t.hit[h][k], 2)}`).join(' '), `| halve=${f(t.halve[h], 2)} | up=${f(t.up[h], 2)}`);
  console.log(' 1h from 5m:', K5.map((k) => `${k}x=${f(t.hit1hFrom5m[k], 2)}`).join(' '), `| touch+20% then holds 10m: ${f(t.touchThenHold, 2)}`);
  console.log(' holders q25/50/75', t.holders.join(' '), '| dexes', t.dexes.map((d) => d.join(':')).join(' '));
}
fs.writeFileSync('stats.json', JSON.stringify(out, null, 1));

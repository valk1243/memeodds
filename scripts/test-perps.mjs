// Perps engine checks with fake prices: open, PnL, fees, funding, TP/SL, partial close, liquidation, caps.
import os from 'node:os';
import path from 'node:path';
process.env.DATA_DIR = path.join(os.tmpdir(), 'memeodds-perps-' + Date.now());
const { db } = await import('../server/store.js');
const P = await import('../server/perps.js');

let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fails++; };
const near = (a, b, tol = 0.01) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
const W = 'Wa11et1111111111111111111111111111111111111', W2 = 'Wa11et2222222222222222222222222222222222222';
const btc = db.coins.BTC = { mint: 'BTC', symbol: 'BTC', major: true, tier: 'major', eligible: true, tracked: true, price: 60000, priceAt: Date.now() };
const setPx = (v) => { btc.price = v; btc.priceAt = Date.now(); };
db.paper = { [W]: 1000, [W2]: 1000 };

// quote
const q = P.quote({ mint: 'BTC', side: 'long', collateral: 100, lev: 10 });
ok(q.size === 1000 && q.entry > 60000 && q.entry < 60100, `10x long on $100 = $1,000 size, entry ${q.entry.toFixed(0)} just above mark (spread)`);
ok(q.liq > 54000 && q.liq < 57500, `liquidation price ${q.liq.toFixed(0)} about 7% below entry at 10x`);
let threw = ''; try { P.quote({ mint: 'BTC', side: 'long', collateral: 100, lev: 50 }); } catch (e) { threw = e.message; }
ok(/up to 20x/.test(threw), 'leverage above the max is refused');

// open, price up 5% -> ~+50% on collateral
const { position: a } = P.openPaper(W, { mint: 'BTC', side: 'long', collateral: 100, lev: 10 });
ok(near(db.paper[W], 900), 'collateral taken from balance');
setPx(63000);
let v = P.mine(W).open[0];
ok(v.pnl > 40 && v.pnl < 50, `BTC +5% -> long PnL $${v.pnl.toFixed(2)} on $100 at 10x`);

// partial close half
const half = await P.close(W, a.id, 0.5);
ok(half.paidOut > 70 && half.paidOut < 75, `closing half pays $${half.paidOut} (half collateral + half PnL - fees)`);
ok(near(P.mine(W).open[0].size, 500), 'half the position stays open');

// short with take-profit
const { position: s } = P.openPaper(W2, { mint: 'BTC', side: 'short', collateral: 50, lev: 5, tp: 60000, sl: 66000 });
threw = ''; try { P.openPaper(W2, { mint: 'BTC', side: 'short', collateral: 50, lev: 5, tp: 65000 }); } catch (e) { threw = e.message; }
ok(/below the entry/.test(threw), 'take-profit on the wrong side is refused');
setPx(59900); await P.perpTick(false);
const shortDone = db.perps.closed.find((x) => x.id === s.id);
ok(shortDone && shortDone.reason === 'take-profit' && shortDone.pnl > 0, `short take-profit fires at the target (PnL $${shortDone?.pnl})`);

// funding: crowd long, check rate is positive and longs pay
for (let i = 0; i < 3; i++) P.openPaper(W2, { mint: 'BTC', side: 'long', collateral: 200, lev: 10 });
ok(P.fundingRate('BTC') > 0.0000125, `crowded longs -> funding ${(P.fundingRate('BTC') * 100).toFixed(4)}%/h, longs pay`);
db.perps.funding.BTC.at -= 8 * 36e5; await P.perpTick(false); // pretend 8 hours passed
const f = P.mine(W2).open[0];
ok(f.funding > 0, `after 8h a long has paid $${f.funding.toFixed(2)} in funding`);

// liquidation: crash 12%
const before = db.perps.liquidations;
setPx(52000); await P.perpTick(false);
ok(db.perps.liquidations > before && P.mine(W2).open.length === 0, `BTC -13% liquidates the 10x longs (${db.perps.liquidations - before} liquidated)`);
ok(db.perps.feed.some((e) => e.type === 'liquidated'), 'liquidations show in the public feed');

// stale price: no liquidations, no closes
const { position: z } = P.openPaper(W, { mint: 'BTC', side: 'long', collateral: 20, lev: 2 });
btc.priceAt = Date.now() - 10 * 60e3;
threw = ''; try { await P.close(W, z.id, 1); } catch (e) { threw = e.message; }
ok(/catching up/.test(threw), 'cannot close on a stale price');
btc.priceAt = Date.now();

// caps
threw = ''; try { P.quote({ mint: 'BTC', side: 'long', collateral: 9000, lev: 20 }); P.openPaper(W, { mint: 'BTC', side: 'long', collateral: 9000, lev: 20 }); } catch (e) { threw = e.message; }
ok(/Biggest position|Not enough/.test(threw), 'oversized position is refused');

// realized PnL feeds the leaderboard
const r = P.realized();
ok(r[W] != null && r[W2] < -500, `leaderboard counts perp PnL (wallet 1 ${r[W]?.toFixed(2)}, wallet 2 ${r[W2]?.toFixed(2)})`);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);

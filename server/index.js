// MEMEODDS: Kalshi-style yes/no markets on Solana memecoins. Questions depend on the coin's size, odds open
// from real data, and every market settles from chain data on its own.
import fs from 'node:fs';
import path from 'node:path';
// local dev: load data/.env.local written by scripts/setup.mjs (Fly uses real secrets)
try { for (const l of fs.readFileSync(new URL('../data/.env.local', import.meta.url), 'utf8').split('\n')) { const [k, ...v] = l.split('='); if (k && !(k in process.env)) process.env[k] = v.join('=').trim(); } } catch { /* none */ }
const { config, ROOT } = await import('./config.js');
const { default: express } = await import('express');
const { flushAll } = await import('./store.js');
const { api } = await import('./api.js');
const { startEngine } = await import('./engine.js');
const { checkMode, mode } = await import('./trade.js');

const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));
app.use('/api', api);
const web = path.join(ROOT, 'web');
app.use(express.static(web, { maxAge: '5m', setHeaders: (res, p) => { if (p.endsWith('.html') || p.endsWith('.js') || p.endsWith('.css')) res.setHeader('Cache-Control', 'no-cache'); } }));
app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(web, 'index.html')));

await checkMode();
setInterval(checkMode, 5 * 60e3);
app.listen(config.PORT, () => console.log(`[memeodds] on :${config.PORT} | money on ${config.CLUSTER} | ${mode.onchain ? 'on-chain trades' : 'paper trades (house not funded)'}`));
if (process.env.NO_ENGINE !== '1') startEngine();
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { flushAll(); process.exit(0); });

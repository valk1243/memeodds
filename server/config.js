// MEMEODDS config. Markets read mainnet memecoin data; money (test USDC) and outcome tokens live on devnet
// until the program is audited and the user says go.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const str = (k, d = '') => (process.env[k] ?? d).trim();
const num = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? Number(process.env[k]) : d);

export const config = {
  PORT: num('PORT', 7960),
  PUBLIC_URL: str('PUBLIC_URL'),
  // where the money lives (devnet by default)
  CLUSTER: str('CLUSTER', 'devnet'),
  RPC: str('RPC', 'https://api.devnet.solana.com'),
  // where the memecoins live (always mainnet)
  DATA_RPC: str('DATA_RPC', 'https://api.mainnet-beta.solana.com'),
  HOUSE_KEY: str('HOUSE_KEY'),               // pays fees, mints outcome tokens, holds the vault
  USDC_MINT: str('USDC_MINT'),               // devnet: our own test USDC (made by scripts/setup.mjs)
  FEE_BPS: num('FEE_BPS', 100),              // 1% of each buy/sell to the house
  PERP_FEE_BPS: num('PERP_FEE_BPS', 6),      // 0.06% of position size to open and again to close
  FAUCET_USDC: num('FAUCET_USDC', 1000),     // test USDC per faucet claim (devnet only)
  ADMIN_TOKEN: str('ADMIN_TOKEN'),
  WORLD_APP_ID: str('WORLD_APP_ID'),         // World ID app (developer.worldcoin.org); empty = badge off
  WORLD_ACTION: str('WORLD_ACTION', 'verify-human'),
  TICK_MS: num('TICK_MS', 20000),            // price/curve polling for live markets
  DISCOVER_MS: num('DISCOVER_MS', 180000),   // look for new eligible coins
};
export const isDevnet = () => config.CLUSTER !== 'mainnet';

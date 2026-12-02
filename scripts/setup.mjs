// One-time devnet setup: house wallet (MEMEODDS only), devnet SOL, test USDC mint. Writes keys/calledit-keys.json
// and data/.env.local. Safe to re-run: keeps existing keys.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { Connection, Keypair, LAMPORTS_PER_SOL, SystemProgram, Transaction } from '@solana/web3.js';
import { MINT_SIZE, TOKEN_PROGRAM_ID, getMinimumBalanceForRentExemptMint, createInitializeMint2Instruction } from '@solana/spl-token';
import bs58 from 'bs58';

const KF = new URL('../keys/calledit-keys.json', import.meta.url);
const conn = new Connection(process.env.RPC || 'https://api.devnet.solana.com', 'confirmed');
let k = fs.existsSync(KF) ? JSON.parse(fs.readFileSync(KF)) : {};
if (!k.house) { const h = Keypair.generate(); k.house = { address: h.publicKey.toBase58(), secret: bs58.encode(h.secretKey) }; }
if (!k.adminToken) k.adminToken = crypto.randomBytes(18).toString('base64url');
k.created ||= new Date().toISOString();
fs.writeFileSync(KF, JSON.stringify(k, null, 1));
const house = Keypair.fromSecretKey(bs58.decode(k.house.secret));
console.log('house', house.publicKey.toBase58());

let bal = await conn.getBalance(house.publicKey);
for (let i = 0; i < 3 && bal < 1 * LAMPORTS_PER_SOL; i++) {
  try {
    const sig = await conn.requestAirdrop(house.publicKey, 2 * LAMPORTS_PER_SOL);
    await conn.confirmTransaction(sig, 'confirmed');
  } catch (e) { console.log('airdrop failed:', e.message.slice(0, 120)); await new Promise((r) => setTimeout(r, 4000)); }
  bal = await conn.getBalance(house.publicKey);
}
console.log('devnet SOL', bal / LAMPORTS_PER_SOL);

if (!k.usdcMint && bal > 0.01 * LAMPORTS_PER_SOL) {
  const m = Keypair.generate();
  const tx = new Transaction().add(
    SystemProgram.createAccount({ fromPubkey: house.publicKey, newAccountPubkey: m.publicKey, space: MINT_SIZE, lamports: await getMinimumBalanceForRentExemptMint(conn), programId: TOKEN_PROGRAM_ID }),
    createInitializeMint2Instruction(m.publicKey, 6, house.publicKey, null));
  const { blockhash } = await conn.getLatestBlockhash(); tx.recentBlockhash = blockhash; tx.feePayer = house.publicKey; tx.sign(house, m);
  const sig = await conn.sendRawTransaction(tx.serialize()); await conn.confirmTransaction(sig, 'confirmed');
  k.usdcMint = m.publicKey.toBase58();
  fs.writeFileSync(KF, JSON.stringify(k, null, 1));
  console.log('test USDC mint', k.usdcMint);
}
fs.writeFileSync(new URL('../data/.env.local', import.meta.url), `HOUSE_KEY=${k.house.secret}\nUSDC_MINT=${k.usdcMint || ''}\nADMIN_TOKEN=${k.adminToken}\n`);
console.log(k.usdcMint ? 'ready' : 'needs devnet SOL: send some to ' + house.publicKey.toBase58() + ' (faucet.solana.com) and re-run');

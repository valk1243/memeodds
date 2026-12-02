// Money side (devnet by default). Each market has two SPL mints, YES and NO, minted by the house.
// Every trade is ONE atomic transaction the user signs and the house co-signs:
//   buy:    user USDC -> vault  +  house mints outcome tokens -> user
//   sell:   user burns outcome tokens  +  vault USDC -> user
//   redeem: user burns winning tokens  +  vault pays $1 each
// The house pays the network fee, so users need no SOL.
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, ComputeBudgetProgram } from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID, MINT_SIZE, getMinimumBalanceForRentExemptMint, createInitializeMint2Instruction,
  getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction, createMintToCheckedInstruction, createBurnCheckedInstruction,
} from '@solana/spl-token';
import bs58 from 'bs58';
import { config } from './config.js';

export const conn = new Connection(config.RPC, 'confirmed');
export const house = (() => { try { return config.HOUSE_KEY ? Keypair.fromSecretKey(bs58.decode(config.HOUSE_KEY)) : null; } catch { console.error('[memeodds] HOUSE_KEY invalid'); return null; } })();
export const DEC = 6; // USDC and outcome tokens both use 6 decimals, 1 token = $1 at settlement
const U = (x) => BigInt(Math.round(x * 10 ** DEC));
const bad = (m, s = 400) => Object.assign(new Error(m), { status: s });
export const isAddr = (s) => { try { return typeof s === 'string' && new PublicKey(s).toBytes().length === 32 && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s); } catch { return false; } };
const usdc = () => new PublicKey(config.USDC_MINT);
const ata = (owner, mint) => getAssociatedTokenAddressSync(mint, owner, true);
const budget = () => [ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 })];

// make the YES/NO mints for a market (house pays rent, house is mint authority)
export async function createOutcomeMints() {
  if (!house) throw bad('HOUSE_KEY not set', 503);
  const yes = Keypair.generate(), no = Keypair.generate();
  const rent = await getMinimumBalanceForRentExemptMint(conn);
  const tx = new Transaction().add(...budget());
  for (const k of [yes, no]) {
    tx.add(SystemProgram.createAccount({ fromPubkey: house.publicKey, newAccountPubkey: k.publicKey, space: MINT_SIZE, lamports: rent, programId: TOKEN_PROGRAM_ID }),
      createInitializeMint2Instruction(k.publicKey, DEC, house.publicKey, null));
  }
  const sig = await sendAndConfirm(tx, [house, yes, no]);
  return { yesMint: yes.publicKey.toBase58(), noMint: no.publicKey.toBase58(), sig };
}

async function partial(tx, user) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  tx.feePayer = house.publicKey; tx.recentBlockhash = blockhash;
  tx.partialSign(house);
  return { tx: tx.serialize({ requireAllSignatures: false }).toString('base64'), lastValidBlockHeight, blockhash };
}

export async function buildBuy({ wallet, outMint, payUsd, shares }) {
  if (!house) throw bad('HOUSE_KEY not set', 503);
  const user = new PublicKey(wallet), om = new PublicKey(outMint), um = usdc();
  const tx = new Transaction().add(...budget(),
    createAssociatedTokenAccountIdempotentInstruction(house.publicKey, ata(house.publicKey, um), house.publicKey, um),
    createAssociatedTokenAccountIdempotentInstruction(house.publicKey, ata(user, om), user, om),
    createTransferCheckedInstruction(ata(user, um), um, ata(house.publicKey, um), user, U(payUsd), DEC),
    createMintToCheckedInstruction(om, ata(user, om), house.publicKey, U(shares), DEC));
  return partial(tx, user);
}
export async function buildSell({ wallet, outMint, shares, getUsd }) {
  if (!house) throw bad('HOUSE_KEY not set', 503);
  const user = new PublicKey(wallet), om = new PublicKey(outMint), um = usdc();
  const tx = new Transaction().add(...budget(),
    createAssociatedTokenAccountIdempotentInstruction(house.publicKey, ata(user, um), user, um),
    createBurnCheckedInstruction(ata(user, om), om, user, U(shares), DEC),
    createTransferCheckedInstruction(ata(house.publicKey, um), um, ata(user, um), house.publicKey, U(getUsd), DEC));
  return partial(tx, user);
}

// perps: the user moves collateral (USDC) to the house in one signed transfer; closing pays back from the house
export async function buildDeposit({ wallet, usd }) {
  if (!house) throw bad('HOUSE_KEY not set', 503);
  const user = new PublicKey(wallet), um = usdc();
  const tx = new Transaction().add(...budget(),
    createAssociatedTokenAccountIdempotentInstruction(house.publicKey, ata(house.publicKey, um), house.publicKey, um),
    createTransferCheckedInstruction(ata(user, um), um, ata(house.publicKey, um), user, U(usd), DEC));
  return partial(tx, user);
}
export async function payOut(wallet, usd) {
  if (!house) throw bad('HOUSE_KEY not set', 503);
  const user = new PublicKey(wallet), um = usdc();
  const tx = new Transaction().add(...budget(),
    createAssociatedTokenAccountIdempotentInstruction(house.publicKey, ata(user, um), user, um),
    createTransferCheckedInstruction(ata(house.publicKey, um), um, ata(user, um), house.publicKey, U(usd), DEC));
  return sendAndConfirm(tx, [house]);
}

// user sends the signed tx; we relay and confirm
export async function relay(b64) {
  const raw = Buffer.from(b64, 'base64');
  const sig = await conn.sendRawTransaction(raw, { skipPreflight: false, maxRetries: 4 });
  const tx = Transaction.from(raw);
  const res = await conn.confirmTransaction({ signature: sig, blockhash: tx.recentBlockhash, lastValidBlockHeight: (await conn.getBlockHeight()) + 150 }, 'confirmed');
  if (res.value.err) throw bad('Transaction failed on chain.');
  return sig;
}
// check a relayed tx matches exactly what we built (same message), so a user cannot swap instructions
export function sameMessage(b64Signed, b64Built) {
  const a = Transaction.from(Buffer.from(b64Signed, 'base64')), b = Transaction.from(Buffer.from(b64Built, 'base64'));
  return a.serializeMessage().equals(b.serializeMessage());
}

export async function sendAndConfirm(tx, signers) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  tx.feePayer = house.publicKey; tx.recentBlockhash = blockhash; tx.sign(...signers);
  const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 4 });
  await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');
  return sig;
}

// devnet faucet: house mints test USDC to the user
export async function faucet(wallet, amount) {
  const user = new PublicKey(wallet), um = usdc();
  const tx = new Transaction().add(...budget(),
    createAssociatedTokenAccountIdempotentInstruction(house.publicKey, ata(user, um), user, um),
    createMintToCheckedInstruction(um, ata(user, um), house.publicKey, U(amount), DEC));
  return sendAndConfirm(tx, [house]);
}

export async function tokenBal(owner, mint) {
  try { const r = await conn.getTokenAccountBalance(ata(new PublicKey(owner), new PublicKey(mint))); return Number(r.value.uiAmount || 0); } catch { return 0; }
}
export async function solBal(pk) { try { return (await conn.getBalance(new PublicKey(pk))) / 1e9; } catch { return 0; } }

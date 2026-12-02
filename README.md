# MEMEODDS

**Prediction markets and perps for memecoins and crypto, on Solana.** Yes/no markets where the questions fit the coin's size, the odds open from real data, and every market settles on its own, plus leveraged long/short perps on the majors and the biggest memecoins.

Live at **memeodds.markets** · Built for the Solana Perps & Prediction Markets Hackathon (Dec 2026).

## What's in it

| | |
|---|---|
| **Prediction markets** | Yes/no markets on ~40 migrated Solana memecoins and 10 majors, 350+ live at a time, settled automatically every 20 seconds |
| **Size-aware questions** | A $300K coin gets "hits $1M by midnight?"; a $300M coin gets a Kalshi-style Friday 4 PM price ladder |
| **Majors** | BTC, ETH, SOL, XRP, BNB, DOGE, HYPE, SUI, LINK, AVAX: price ladders, up/down, hits, and drops |
| **Long / Short on any market** | One click picks the plainest market and side for your direction; every Yes/No is labeled long or short |
| **Perps** | Up to 20x on BTC/ETH, 15x SOL, 10x other majors, 5x blue-chip memecoins, 3x established memecoins. Funding, liquidations, take-profit/stop-loss, partial closes, insurance fund, public liquidation feed |
| **Leaderboard** | Prediction-market and perp PnL combined; World ID "unique human" badge |

## The idea

Prediction markets work when the question fits the thing being predicted. Nobody asks where a 2-hour-old coin will close on Friday, and nobody asks whether BTC will 2x by midnight. MEMEODDS sorts every coin into a tier by size and asks the questions traders in that tier actually argue about. Only coins that have **migrated** off the pump.fun curve are listed.

| Tier | Size | Example questions | Horizon |
|---|---|---|---|
| Just migrated | under $1M | Hits about 2x by midnight? Above $440K at 8 PM ET? Falls 40% in 4 hours? More holders by tomorrow? | hours to a day |
| Runners | $1M to $10M | Hits $5M before Sunday? Flips the next coin up? Falls below $2M this week? | day to week |
| Established | $10M to $100M | Friday 4 PM ladder (above $22M / $25M / $28M ...)? Up by midnight? | week |
| Blue chips | $100M+ | Friday 4 PM ladder in 5% steps, up/down, falls below, flips | week |
| Majors | BTC, ETH, SOL ... | BTC above $58K / $59K / $60K / $61K / $62K at Friday 4 PM? Above $60K at 8 PM? Falls below $56K before Sunday? | day to week |

## Real odds, not guesses

`research/` pulls about 600 live Solana memecoin pools from GeckoTerminal and DexScreener, plus candles for a sample in every tier. From that it measures, per tier: how often a coin touches 1.1x to 5x within 1/4/12/24 hours, how often it halves, how often it is higher after N hours (memecoins bleed), hourly volatility, and how often a +20% touch actually **holds** for 10 minutes (44% don't, which is why every touch market has a hold rule). Majors use each coin's own hourly volatility.

`server/model.js` turns that into opening odds, `server/markets.js` picks thresholds so opening odds land between about 15% and 70%, rounded to numbers people say, and an LMSR market maker (`server/amm.js`) lets trading move the price.

## Perps (`server/perps.js`)

- **Size** = collateral x leverage. **PnL** = size x (mark / entry - 1), mirrored for shorts. Entry includes a spread plus price impact that grows with size.
- **Funding** accrues continuously and moves from the crowded side to the other: the hourly rate grows with the long/short imbalance, capped at 0.05%/h.
- **Liquidation** when equity (collateral + PnL - funding) falls to the maintenance margin (half the initial margin at max leverage). Users never lose more than their collateral; what is left goes to the insurance fund.
- **Take profit / stop loss** on open or later; partial closes; 0.06% fee to open and to close.
- **Safety**: caps on a single position and on the house's net exposure per market; memecoin marks use the median of the last 3 price reads so one wick cannot liquidate anyone; nothing is ever liquidated or closed on a stale price.
- `scripts/test-perps.mjs` checks the math end to end (open, PnL, partial close, funding, TP/SL, liquidation, caps, stale-price guard).

## Listing rules and manipulation caps

The rule behind every number: **pushing a coin to win a market must cost more than the market can pay.**

- Each memecoin tier has listing requirements: liquidity, age, holders, volume, top-10 concentration, Jupiter organic score, revoked mint/freeze authority.
- A market's total payout is capped at 2-3% of the coin's liquidity; one wallet can hold at most 25% of a market's cap. Majors are capped at $25K per market.
- Touch markets count only when the price **stays** past the line for 10 straight minutes. Closing-price markets settle on a 10-minute average. One wick or one order at the deadline cannot decide anything.

## Settlement and prices

Fully automatic, every 20 seconds:

- memecoins: market cap and price from Jupiter (DexScreener fallback), holders from Jupiter/GeckoTerminal
- majors: the **median** of Pyth's price account read directly from Solana mainnet (push oracle, used when updated in the last 3 minutes), Coinbase, Kraken and OKX. No single print can settle a market.

## Money and tokens (devnet in beta)

Every prediction market has two SPL mints, YES and NO. Every trade is **one atomic transaction** the user signs in Solflare or Phantom and the house co-signs (USDC to the vault and outcome tokens minted in the same transaction; sells burn and pay in one transaction). Perps move collateral in one signed USDC transfer and pay out from the house on close. The house pays network fees, so users need no SOL, and the server refuses to relay any signed transaction whose message differs from the one it quoted.

## Judges' integrations

- **Solflare**: first-class wallet (Phantom also works)
- **World ID**: optional "unique human" verification per wallet, one World ID per wallet, shown on the leaderboard
- **Perps + prediction markets**: both, sharing one balance and one leaderboard

## Run it

```
npm install
node scripts/setup.mjs                 # devnet house wallet + test USDC (needs devnet SOL from faucet.solana.com)
node server/index.js                   # http://localhost:7960
node scripts/test-cycle.mjs            # prediction market checks
node scripts/test-perps.mjs            # perp engine checks
```

Without devnet SOL in the house wallet, the app runs on practice balances with the same pricing, caps, settlement and liquidations.

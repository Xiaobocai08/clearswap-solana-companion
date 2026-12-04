# ClearSwap Verification Report

Both consumer flows (**Check Before You Swap** and **Pay With Any Token**) passed full end-to-end verification. The app runs directly on Node 22 ESM with zero runtime dependencies and serves on `http://127.0.0.1:4177` by default.

## Live Market & Mainnet Evidence

Captured live market and on-chain evidence includes 42 CoinGecko multi-fiat quotes across 7 popular tokens (`USD`, `EUR`, `GBP`, `JPY`, `CAD`, `SGD`), Solana Mainnet RPC mint authority state for 9 SPL mints, and corresponding GeckoTerminal token, pool, and trade feeds (including two freshly launched Solana pools from `new_pools`). CoinGecko quotes were timestamped `2026-12-04 16:02:28 UTC` and aggregated at `16:04:19 UTC`, with per-request UTC timestamps, URLs, RPC params, and slot metadata recorded in [data/verified_consumer_snapshot.json](data/verified_consumer_snapshot.json).

| $250 Buy Check | Snapshot Verdict | Verified Evidence |
| --- | --- | --- |
| **SOL** | Green (`Safe to swap`) | Raydium pool ~$9.91M depth, mint & freeze authorities revoked. On-chain curve impact `0.005023%` (~$0.013) plus ~$0.625 pool fee. |
| **USDC** | Amber (`Use caution`) | Same deep Raydium pool; Solana Mainnet RPC confirms active Mint and Freeze authorities. |
| **$GOAT** | Red (`High risk — think twice`) | $103.69 pool depth (~12 min old); real available reserves cannot satisfy the full $250 buy. |
| **QRC** | Red (`High risk — think twice`) | $1,433.53 Pump.fun pool (~12 min old); on-chain curve pre-fee price impact is **11.47%** (~$28.66 on $250). |

All 9 demo mints compute exact on-chain curve math at $250 (Raydium AMM v4, Orca Whirlpools tick walk, and Pump.fun virtual/real reserves). Other pools lacking a supported curve or exceeding captured tick range explicitly display a labelled liquidity estimate. Checkout evaluates an estimated sale of the payment token to assess merchant exit risk, while the payment itself executes as a direct wallet-signed Solana Pay transfer or Solana Action/Blink.

## Verification Results

| Check | Result |
| --- | --- |
| `node --test` | **32/32 passing** (0 failed, 0 skipped). Covers 6-currency smallest-unit rounding, 3 AMM curve models, snapshot fallback, invalid inputs, Solana Actions (`GET/POST/OPTIONS /api/actions/pay`), unsigned mainnet transaction assembly, shared invoices, and QR matrix validation. |
| Playwright Mobile & Desktop | Verified sequentially at `390×844` touch and `1440×960` desktop. Covers Green/Amber/Red verdict switching, spend sizing, copying Solana Pay URI & Blink URL, opening shared invoices, and blocking high-risk token checkout. **0 console errors, 0 HTTP errors, 0 failed requests, 0 external browser requests.** |
| Live Mainnet Blink E2E | `POST /api/actions/pay` fetched a fresh Solana Mainnet blockhash and generated a 385-byte unsigned USDC `TransferChecked` transaction; rate-limit fallback cleanly preserves snapshot provenance badges and UTC timestamps. |
| Scannable QR Decoding | Byte-exact module match against independent QR reference vectors; OpenCV independently decoded the exact same 176-character Solana Pay URI (`7.051293 USDC` for `€6.50`) from mobile screenshot, desktop screenshot, and isolated QR image. See [screenshots/mobile-payment.png](screenshots/mobile-payment.png). |

All fonts and SVG assets are bundled locally with zero CDN dependencies. For cross-device public Blink sharing via `dial.to`, deploy behind HTTPS and set `PUBLIC_ORIGIN`. Full usage instructions are in [README.md](README.md).

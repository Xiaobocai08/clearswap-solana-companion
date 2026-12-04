# ClearSwap

ClearSwap helps a shopper answer two questions on Solana. **Can I trade this token at my size?** **How much of the token I hold pays this bill?** Enter an amount, read the verdict, or hand a merchant a wallet-ready QR. This is an independent Consumer Apps entry for the Long Tail hackathon. [Official track](https://superteam.fun/earn/listing/long-tail-consumer-apps-with-coingecko-data/)

## Run locally

Use Node.js 22.23.4 or later in the 22.x series. The application has zero runtime packages and requires no install or build step:

```bash
npm start
```

The default listener is [http://127.0.0.1:4177](http://127.0.0.1:4177). Set `OFFLINE=1` to replay captured market evidence deterministically without outbound network calls:

```bash
OFFLINE=1 npm start
```

Environment settings (including `HOST`, `PORT`, `PUBLIC_ORIGIN`, and optional outbound proxy flags) are documented in [.env.example](.env.example).

## Try it

- Choose **SOL** and **$250**. Expand the first check to see the price impact and the pool fee separately. Select **USDC** to see live Solana Mainnet issuer controls (active mint & freeze authorities). The two tokens marked **New** came from GeckoTerminal’s Solana `new_pools` feed — selecting **QRC** highlights an **11.47%** price impact on a 12-minute-old thin pool.
- Choose **Pay Any Token**, enter a merchant wallet, give an item a local price (USD, EUR, GBP, JPY, CAD, or SGD), and pick a payment token. The request shows the exact transferable quantity, an embedded safety badge, a scannable Solana Pay SVG QR code, and a Solana Actions / Blink link. A high-risk token automatically blocks checkout and removes the QR and wallet links.
- Scan an allowed request with a Solana Pay wallet or copy its link. The wallet reviews and signs. A Blink rechecks the safety verdict and the reviewed token quantity before it returns an unsigned transaction.

| Safe swap check (SOL / $250) | High-risk pool warning (QRC / 11.47% impact) |
| --- | --- |
| ![Desktop safety card and five expandable checks](screenshots/desktop-safety.png) | ![Desktop high-risk verdict for thin new pool QRC](screenshots/desktop-high-risk.png) |

| Merchant checkout (EUR → USDC + QR) | Mobile checkout & scannable QR (390×844) |
| --- | --- |
| ![Desktop checkout with USDC request and wallet QR](screenshots/desktop-checkout.png) | ![Mobile payment amount and scannable QR](screenshots/mobile-payment.png) |

## How CoinGecko API is used

CoinGecko v3 quotes seven tokens in USD, EUR, GBP, JPY, CAD and SGD with `/simple/price`. Checkout keeps the provider’s decimal precision and rounds up once to the mint’s smallest unit. For a pasted mint, ClearSwap checks `/simple/token_price/solana`. When a direct listing is unavailable, it combines the GeckoTerminal token USD price with a CoinGecko local-currency/USD rate derived from the same SOL price row. The API returns the method, rate and associated observations. [CoinGecko simple price](https://docs.coingecko.com/reference/simple-price)

GeckoTerminal v2 supplies the token, candidate pools, pool creation time, USD reserve, 24-hour volume and buy/sell counts. Recent executions corroborate activity. Counts reverse when the inspected mint is the quote side. The app prefers a known counterasset, then an on-chain supported curve with comparable depth. SOL and USDC also consider their established Raydium pair. Each verdict names the selected venue. [GeckoTerminal API](https://api.geckoterminal.com/docs/index.html)

## How Solana is used

- Mainnet `getAccountInfo` with `jsonParsed` verifies the account owner, initialized SPL mint, decimals, mint authority, freeze authority and Token-2022 extensions. Missing authority evidence cannot pass a check. [Solana RPC](https://solana.com/docs/rpc/http/getaccountinfo)
- Raydium AMM v4 reads both vaults and pool state at one confirmed slot, deducts pending PnL, and applies the on-chain fee and integer rounding. Fixed-fee Orca Whirlpools walk the captured liquidity ticks at one slot. Pump.fun uses the captured virtual reserves and real output ceiling for curve impact before fees. Unknown curves, adaptive fees or orders extending beyond the captured tick window use a labelled balanced-depth estimate. All nine checked-in examples have an on-chain curve at $250. [Raydium implementation](https://github.com/raydium-io/raydium-amm), [Orca implementation](https://github.com/orca-so/whirlpools), [Pump curve specification](https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_PROGRAM_README.md)
- The check screen models a buy. Checkout models a sale of the payment token to assess the recipient’s potential exit. The payment itself is a direct transfer. Native SOL omits `spl-token`. SPL links identify the mint. Blink POST returns a native transfer or an idempotent recipient associated-account creation plus `TransferChecked`. Each transaction obtains a fresh blockhash from mainnet. [Solana Pay](https://docs.solanapay.com/spec), [Solana Actions](https://solana.com/developers/docs/tools/actions)

## Reading the verdict

The highest-severity check sets the card color. At the captured pool, less than $25,000 depth, at least 5% price impact, insufficient real output or a pool younger than 24 hours triggers red. A mint or freeze authority triggers amber. Transfer restrictions such as a permanent delegate can trigger red. The other checks compare 24-hour sells with all trades and volume with liquidity. Tap any row for the figures and reasoning. A green card describes these five checks at the displayed time. Later fills depend on available liquidity, routing and fees.

## Data and endpoints

The first render can show a verified reading immediately while live data loads. Live market records are cached for a minute. A failed provider read reuses the last verified reading for the same mint, with its original UTC timestamps. An uncovered mint with unreachable providers returns a structured error. Snapshot data includes the request URL, capture time, RPC parameters and slot where applicable. [Verified snapshot](data/verified_consumer_snapshot.json)

| Endpoint | Result |
| --- | --- |
| `GET /api/bootstrap` | Token picks and the captured SOL card |
| `GET /api/check?mint=…&amountUsd=250` | Verdict, five checks, pool, mainnet controls, impact and provenance |
| `GET or POST /api/checkout` | Supply `item, recipient, amount, currency, mint` or a supported `token` symbol. POST accepts JSON. |
| `GET /api/actions/pay` | Action metadata and linked actions. An invoice query produces its payment action. |
| `POST /api/actions/pay` | The linked URL accepts a shopper `account` and returns a wallet-signable transaction. A changed amount or blocked verdict returns 409. |
| `OPTIONS /api/actions/pay`, `GET /actions.json` | Action headers and share-page routing |
| `/pay/<invoice>` | Readable checkout UI for a shared invoice, mapped to an Action |

`view=saved` selects the verified reading on check and checkout. `refresh=1` requests a new read subject to provider cooldown. Set `PUBLIC_ORIGIN` to the actual HTTPS origin of a hosted copy for a Dialect interstitial URL. Local sharing opens the invoice on the running development server. The QR embeds the actual transfer URI and can be scanned from another device.

## Capture and verify

The capture script requests CoinGecko, GeckoTerminal, and Solana Mainnet RPC serially, checkpoints successful responses during retries, and atomically replaces the snapshot only after validating the complete batch.

```bash
npm run capture
npm test
```

The browser audit uses Playwright with Chromium. For reproducible screens, start an offline instance with `OFFLINE=1` and `PORT=4178`, then run the audit script from the project directory. It opens one viewport at a time (390×844 mobile touch and 1440×960 desktop), exercises sharing, both clipboard buttons, blocked payments, and refresh, and verifies zero browser console, HTTP, or external errors.

```bash
playwright-cli --session clearswap open http://127.0.0.1:4178/ --browser chrome --config scripts/playwright.config.json
playwright-cli --session clearswap run-code --filename scripts/audit-browser.js
playwright-cli --session clearswap close
python scripts/verify-qr.py
```

The final command uses OpenCV as an optional verification tool. It reads the actual screenshot pixels and compares the decoded URI to a separately calculated invoice. Verification results and deployment status are in [CLEARSWAP_REPORT.md](CLEARSWAP_REPORT.md). App code is [MIT licensed](LICENSE). The bundled DM Sans font carries its [SIL Open Font License](public/fonts/OFL.txt).

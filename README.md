# SolPulse Lab

**Live demo** [https://solpulse.sicbot.cn](https://solpulse.sicbot.cn)

SolPulse Lab is a read-only Solana research terminal for the CoinGecko × Superteam Long Tail Hackathon. Test a DEX strategy across active and archived pools, quantify what a wallet paid to execute, and compare LP fee income and tokenized equity pricing against their risks. [Trading & Financial Markets track](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data)

## Run locally

Use Node.js 22.12+ or 24 LTS.

```bash
npm ci
npm run dev
```

Open the terminal on port 5173. Vite proxies `/api` to Express on port 4101. [Local development app](http://localhost:5173)

Public mode works without a CoinGecko key. For optional configuration, copy the environment template to `.env` before starting the app. Set `COINGECKO_API_KEY` for Pro access or `SOLANA_RPC_URL` for a dedicated mainnet RPC endpoint. [`.env.example`](.env.example)

```bash
cp .env.example .env
```

In PowerShell, use `Copy-Item .env.example .env`.

```bash
npm test
npm run test:coverage
npm run build
npm start
```

The production app and API share port 4101 by default. [Local production app](http://localhost:4101)

## Terminal walkthrough

| Desk | What to try | What to check |
| --- | --- | --- |
| DEX Backtester | Run a momentum or mean-reversion strategy on SOL/USDC, then include the archive and choose a dead pool. | Adjust order size and fees. Watch execution costs, the underwater curve, and positions stuck after liquidity disappears. |
| Execution Auditor | Enter a Solana address or use one of the three example traders. | Check the matched fill count and look at the reference timestamp, fee availability, and signed slippage in the CSV. |
| LP & RWA Risk Desk | Compare venues for SOL/USDC and move either bound of the LP price range. | Observe the out-of-range fee cut and compare the tokenized equity quotes with the underlying timestamps. |

Open the provenance drawer to inspect sources, capture timestamps, request status, and latency. CoinGecko attribution appears in the data panels and footer. [Data powered by CoinGecko API](https://www.coingecko.com/en/api)

## Architecture

- `web/` uses React, Vite, Tailwind CSS, Recharts, and Lucide. Browser requests use relative Express API paths.
- `server/` uses Express and TypeScript. The market client handles upstream normalization, caching, fallback archives, and provenance. The RPC client reads Solana via `@solana/web3.js`.
- `shared/quant/` contains deterministic TypeScript functions for backtests, execution audits, LP inventory valuation, and RWA parity.
- `tests/` verifies quant invariants, exact math, and HTTP routes with recorded fixtures and no upstream network dependency.

| Method | Route | Input |
| --- | --- | --- |
| GET | `/api/health` | — |
| GET | `/api/pools/solana` | — |
| POST | `/api/backtest` | `poolAddress`, `strategy`, optional fee, sizing, liquidity, lookback and candle controls |
| POST | `/api/wallet/audit` | `address` |
| POST | `/api/lp/plan` | `query`, optional `positionUsd`, `lowerPriceRatio`, `upperPriceRatio`, `horizonDays` |
| GET | `/api/rwa/monitor` | — |

## How CoinGecko API is used

- The DEX Backtester discovers Solana pools and runs strategies on historical pool OHLCV. The pool archive keeps depleted markets available for testing.
- The Execution Slippage Auditor uses onchain trade records and recent, fully closed candles from the same pool to benchmark matched fills. Public wallet coverage depends on RPC evidence and the available pool trade feed.
- The LP & RWA Risk Desk uses Solana pool liquidity, 24-hour volume, and fee tiers for scenario inputs. It compares observed Solana pool prices or CoinGecko token marks with regular-session US equity quotes.

`LIVE_PRO` uses the CoinGecko Pro API with the server-side `x-cg-pro-api-key` header. `LIVE_PUBLIC` uses GeckoTerminal's public Solana endpoints and the public CoinGecko market API. `SNAPSHOT` identifies recorded fallback market data and offline test responses. An archived dead pool in a live discovery payload keeps its own snapshot label.

Pro keys live in a server-only environment variable. The frontend receives a boolean configuration flag, normalized market data, and sanitized provenance.

## How Solana is used

The wallet connector supports Phantom and Solflare, and the auditor accepts a pasted public address. The server uses `@solana/web3.js` to read confirmed SOL balances, SPL token accounts, recent transaction signatures, and observable swap evidence on Solana mainnet. It matches swaps to earlier prices from the same pool and accounts for attributable transaction fees. RPC availability is tracked independently of market data availability.

## Quant assumptions

- Signals use completed candles and orders start at a subsequent open. The impact model charges `baseSlippageBps + impactCoefficientBps × orderSizeUsd / poolLiquidityUsd` on each side. Fees are also charged per side. Where historical reserves are unavailable, the observed reserve or a user-supplied depth is a constant proxy. Zero-depth bars cannot execute.
- Including inactive pools makes failures visible. Results describe the chosen pool and interval. Universe-level research would require a point-in-time pool universe. Annualized metrics extrapolate the observed period. The ledger separates closed trades from any position still open.
- Positive execution slippage is adverse. Benchmarks use already observable prices, so gaps and missing references reduce audit coverage. A partial total includes observed slippage and known fees. The grade uses notional-weighted signed slippage.
- Constant-product and CLMM scenarios value LP inventory and its original hold basket at each shock. Exact DLMM valuation requires bin inventory. The pool planner labels the continuous-range proxy when only aggregate data is available. Fee APR extrapolates the latest 24-hour volume and disclosed pool fee tier. Out-of-range concentrated positions project zero fee income after the shock.
- RWA parity is the signed difference versus an available underlying USD benchmark. Cross-pool dispersion measures venue price differences. Token prices and equity references have their own timestamps.

## Deploy on banwa

From the project directory on the VPS, use the Node.js runtime and lockfile.

```bash
cp -n .env.example .env
npm ci
npm run build
npm prune --omit=dev
npm start
```

Run `npm start` under the VPS service manager with this directory as the working directory. Point the HTTPS reverse proxy for the public hostname at `127.0.0.1:4101`. The production server serves both the compiled API and `web/dist`.

```bash
curl --fail http://127.0.0.1:4101/api/health
curl --fail http://127.0.0.1:4101/api/pools/solana
```

## Screenshots

The screenshots below were captured on the deployed app in `LIVE_PRO` mode using CoinGecko Analyst API data.

### DEX Backtester

![Completed DEX backtest with KPI cards, equity and underwater drawdown charts, and CoinGecko attribution](docs/screenshots/backtester.png)

The equity curve shows how simulated capital changed after modeled execution costs. The underwater chart shows the decline from each prior equity peak.

### Execution Slippage Auditor

![Live slippage distribution and worst fills for a sample Solana wallet](docs/screenshots/execution-auditor.png)

The sample wallet audit grades matched swaps and shows the hidden slippage on the most costly fills against timestamped market references.

### LP & RWA Risk Desk

![LP fee income versus impermanent loss scenario curves and the Solana tokenized equity risk radar](docs/screenshots/lp-rwa-desk.png)

The scenario curve compares projected LP fees and impermanent loss across price shocks. The Solana tokenized equity radar tracks premiums and discounts, cross-pool spreads, and liquidity risk.

Follow the three desks in the [2m45s demo script](docs/demo-script.md).


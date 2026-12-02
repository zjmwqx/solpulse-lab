# SolPulse Lab · Hackathon demo

**Runtime** 2:45 · **Track** Trading & Financial Markets · **Event** CoinGecko × Superteam Long Tail Hackathon

Open the live production app and start on **DEX Backtester**. Let the default run finish before recording. Trim request waits in the edit and keep the `LIVE_PRO` and archive source badges visible when they appear. Read any numbers you highlight from the recorded run. [https://solpulse.sicbot.cn](https://solpulse.sicbot.cn)

## 0:00–0:14 · Hook

**On screen.** Open on the completed backtest. Move the cursor from **Total return** to **Max drawdown**. Keep the SolPulse Lab header and CoinGecko credit in frame.

**Voiceover.** “A Solana strategy can look great on paper. Then liquidity dries up, your fill slips, and the fees you expected never arrive. SolPulse Lab puts those costs and risks on screen.”

## 0:14–0:38 · Run the backtest

**On screen.** In **Liquidity pool**, choose **SOL / USDC · raydium**. Keep **Momentum Breakout** and **Hourly**, then click **Run backtest**. Hover a dip in **Equity curve** and point to the same period in **Underwater drawdown**.

**Voiceover.** “We replay real CoinGecko onchain market data. This breakout strategy reads completed candles and can trade at the next open. We charge a pool fee and model impact from order size relative to liquidity. The equity curve shows what’s left. Drawdown shows how far it fell from its peak.”

## 0:38–1:04 · Bring a failed pool back into view

**On screen.** Scroll to the top. Check **Include dead / rugged pools**, then select **LIBRA / SOL · meteora · DEAD** in **Liquidity pool**. Check **Assume depth before depletion**, leave the default depth, and click **Run backtest**. Scroll back to the result notes and point to the depth assumption. Click **API Provenance**, highlight the OHLCV entry and its timestamp, then click **Close dialog**.

**Voiceover.** “If we only test pools that survived, we miss the failures. Here’s a depleted LIBRA pool, still available for replay. We label the assumed depth for earlier candles and model a final zero-depth bar that blocks fills. That’s how we tackle survivorship bias within the archive. Provenance shows exactly where the candles came from.”

## 1:04–1:37 · Price the hidden slippage

**On screen.** Click **Slippage Auditor**, then click **Raydium trader 01** under **Sample wallets** to run the audit. Start on **Execution grade** and its matched-versus-observed count. Scroll to **Worst fills** and trace one row from **Fill price** through **Reference**, **Slippage**, and **Cost**. Overlay `USD slippage = side-adjusted price gap × token quantity`.

**Voiceover.** “A Solana swap tells us what the wallet got. We match each fill to a recent candle from the same pool that had already closed. Pay above that mark on a buy, or sell below it, and that price gap times the tokens traded is hidden slippage in dollars. The grade weights matched fills by reference trade value. Known transaction fees go into total execution cost.”

## 1:37–2:07 · Stress-test the LP position

**On screen.** Scroll to the top and click **LP & RWA Risk Desk**. Keep **SOL/USDC** and the default position and ranges. In **Venue comparison**, click the **orca** row. Scroll to **Fee income vs impermanent loss**. Click the **Price shock** slider thumb at **+30%**, then press **Left Arrow** twice to move to **+20%**. Let the **Fee breakeven** and **Net vs HODL** cards update.

**Voiceover.** “Now let’s stress a concentrated SOL–USDC position. A thirty-percent price jump takes this position outside its range, and projected fees drop to zero. Pull the shock back to twenty percent and fees come back into the estimate. The curve shows whether those fees cover impermanent loss versus simply holding the same tokens.”

## 2:07–2:33 · Read the tokenized equity radar

**On screen.** Scroll to **Tokenized equity risk radar**. Trace the **NVDAx** row through **Reference**, **Premium / discount**, **Cross-pool spread**, and **Liquidity risk**. Pause on the price timestamps and data badge.

**Voiceover.** “The same liquidity question matters for tokenized equities. Here’s Nvidia’s xStock on Solana. We show the token mark alongside an underlying equity reference, then surface the premium or discount, venue spread, and pool liquidity. Check the timestamps before interpreting a gap. They tell you when each price was observed.”

## 2:33–2:45 · Close

**On screen.** Scroll to the top. Leave the three module tabs and **Data powered by CoinGecko API** in frame, then cut at **2:45**.

**Voiceover.** “Open SolPulse Lab, run a strategy, and audit a sample wallet. Then move the price shock and see how much liquidity risk changes the trade.”

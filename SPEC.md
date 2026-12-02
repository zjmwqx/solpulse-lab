# P01 SPEC — SolPulse Lab（Long Tail Hackathon：Trading & Financial Markets 赛道）

- **目标赛事**：CoinGecko × Superteam Long Tail Hackathon — [Trading & Financial Markets](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data)
- **奖池**：1st **\$3,000 USDC** / 2nd **\$2,000 USDC** / 3rd **\$1,250 USDC**（+ 1 年 CoinGecko Lite API 套餐）
- **截止时间**：2026-12-15 23:59 UTC（开奖：2026-12-22）
- **核心评委标准**：`Are the numbers right, and is the risk handled?`（数字必须精确可复核、风险显式可见、真实使用 CoinGecko 数据、有实质 Solana 集成、非 Builder Kit 换皮）。

---

## 一、产品定位（与官方 Screener 样例彻底拉开代差）

**SolPulse Lab** 是面向 Solana 交易员与 LP 的**量化执行审计与风控实验室**，整合三大高频硬核工具模块：

1. **Module 1：Wallet Execution-Quality & Hidden Slippage Auditor（钱包执行质量与隐性滑点审计）**
   - 用户可连接 Phantom/Solflare 钱包或直接输入任意 Solana 钱包地址（提供 3 个真实高频公开示例地址一键体验）；
   - 通过后端代理调用 CoinGecko Onchain Wallet Trades + Pool OHLCV/Trades + Solana RPC 余额校验；
   - 逐笔对比真实成交价 vs 同期池子市场价，量化**隐性滑点（bps & USD 损耗）**、手续费拖累、最差成交 Top 5，并支持导出 JSON/CSV 审计报告。
2. **Module 2：Survivorship-Bias-Free DEX Strategy Backtester（无幸存者偏差 DEX 策略回测器）**
   - 直接读取 CoinGecko 保留的 Solana 活跃池与已衰减/归零池历史 OHLCV 数据；
   - 内置确定性量化引擎（Momentum Breakout / Mean Reversion / Volatility-Targeted Sizing），显式参数化**交易费率 bps + 基于池子流动性的冲击滑点模型**；
   - 输出净值曲线、水下回撤曲线（Underwater Drawdown）、Sharpe、Sortino、Max Drawdown、Win Rate、Profit Factor 与逐笔模拟成交明细。
3. **Module 3：Concentrated LP & Tokenized-Stock (RWA) Risk Desk（集中流动性 LP 与代币化美股溢价监控台）**
   - 对比同一交易对在 Raydium CLMM / Orca / Meteora 池子的真实历史手续费年化 vs 价格区间无常损失（Impermanent Loss）情景矩阵；
   - 实时监控 Solana 上代币化股票/ETF（如 NVDAx / TSLAx / QQQx / CRCLx 等 CoinGecko RWA 端点数据）的池子流动性、深度与溢价风险提示。

---

## 二、技术架构与硬性要求

- **技术栈**：TypeScript + React + Vite + Tailwind CSS + Recharts（前端 `web/`） + Node.js/Express TypeScript API（后端 `server/`） + 独立纯数学引擎 `shared/quant/` + Vitest 完整单元测试。
- **CoinGecko 数据层（严格安全 & 透明溯源）**：
  - 所有 CoinGecko 请求**仅在后端发起**，前端绝不接触 `COINGECKO_API_KEY`；
  - 支持 3 种显式数据模式并在 UI 顶栏清晰徽标展示：
    1. `LIVE_PRO`（配置 `COINGECKO_API_KEY` 时直连 `https://pro-api.coingecko.com/api/v3` 并携带 `x-cg-pro-api-key`）；
    2. `LIVE_PUBLIC`（未配置 Pro Key 时自动使用 `https://api.geckoterminal.com/api/v2` + `https://api.coingecko.com/api/v3` 公开实时链上数据，确保零配置也能跑真实 Solana 池子！）；
    3. `SNAPSHOT`（仅当上游限流/离线或跑自动化单测时使用的真实历史快照，绝不把快照伪装成实时数据）。
  - 每次响应必须附带 `provenance` 数组（endpoint、timestamp、sourceMode、status），UI 底部及卡片必须严格展示 `Data powered by CoinGecko API` 官方归因链接。
- **Solana 集成**：
  - 集成 `@solana/web3.js`（读取钱包 SOL/SPL 实时余额与最近交易签名摘要）+ 前端浏览器钱包连接（支持 Phantom/Solflare Standard Wallet，并允许无插件直接粘贴任意 Solana 地址）。
- **部署目标**：本地 `npm run dev` 一键启动 + Docker/Node 生产构建部署至 `banwa` VPS 对外提供 HTTPS 公网 Demo。

---

## 三、交付与验收清单（对照黑客松提交要求）

- [ ] 完整可运行前后端代码 + 单元测试全部通过（含滑点数学、IL 数学、回测引擎边界测试）
- [ ] `.gitignore` 严格忽略 `.env`，仓库内绝无真实 API Key；提供完整 `.env.example`
- [ ] 高质量 `README.md`（含快速启动、`How CoinGecko API is used`、`How Solana is used`、2–4 张真实界面截图）
- [ ] `banwa` 公网可访问 Demo URL
- [ ] ≤ 3 分钟高清演示视频脚本与录制成品
- [ ] 公开 GitHub 仓库（`zjmwqx/solpulse-lab`）+ Superteam Earn 正式提交

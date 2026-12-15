import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { PublicKey } from '@solana/web3.js';
import express, { type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import { z } from 'zod';
import { runBacktest } from '../shared/quant/backtest.js';
import { planLp } from '../shared/quant/lpRisk.js';
import { analyzeRwaParity } from '../shared/quant/rwaParity.js';
import { auditSlippage } from '../shared/quant/slippage.js';
import { CoinGeckoClient } from './coingeckoClient.js';
import { SolanaClient } from './solanaClient.js';
import { sampleWallets, type Provenance, type SourceMode } from '../shared/market.js';

const base58Key = z.string().trim().min(32).max(44).refine((value) => {
  try {
    return new PublicKey(value).toBase58() === value;
  } catch {
    return false;
  }
}, 'Enter a valid Solana address');

const backtestRequest = z.object({
  poolAddress: base58Key,
  strategy: z.enum(['momentum_breakout', 'mean_reversion', 'vol_target_trend']),
  initialCapitalUsd: z.number().min(Number.EPSILON).max(10_000_000).optional(),
  orderSizeUsd: z.number().positive().max(10_000_000).optional(),
  feeBps: z.number().min(0).max(1000).optional(),
  baseSlippageBps: z.number().min(0).max(2500).optional(),
  impactCoefficientBps: z.number().min(0).max(100_000).optional(),
  poolLiquidityUsd: z.number().min(0).max(10_000_000_000).optional(),
  lookback: z.number().int().min(2).max(100).optional(),
  stopLossPct: z.number().positive().lt(1).optional(),
  targetVolatility: z.number().min(Number.EPSILON).max(5).optional(),
  timeframe: z.enum(['hour', 'day']).default('hour'),
  limit: z.number().int().min(3).max(1000).default(168),
  replayArchive: z.boolean().optional(),
});

const lpRequest = z.object({
  query: z.string().trim().min(2).max(90).regex(/^[\w./$ -]+$/).default('SOL/USDC'),
  positionUsd: z.number().min(Number.EPSILON).max(10_000_000).default(10_000),
  lowerPriceRatio: z.number().min(0.01).lt(1).default(0.8),
  upperPriceRatio: z.number().gt(1).max(20).default(1.25),
  horizonDays: z.number().int().min(1).max(365).default(30),
});

interface MarketClient extends Pick<CoinGeckoClient,
  'configuredMode' | 'proConfigured' | 'listPools' | 'getPoolCandles' |
  'getWalletTrades' | 'findPools' | 'getRwaAssets'> {}

interface RpcClient extends Pick<SolanaClient, 'getStatus' | 'getWalletSummary'> {}

export interface AppOptions {
  market?: MarketClient;
  solana?: RpcClient;
  production?: boolean;
  staticDirectory?: string;
  snapshotOnly?: boolean;
}

function errorEnvelope(message: string, code: string, sourceMode: SourceMode,
  provenance: Provenance[] = [], notes: string[] = []) {
  return { error: message, code, sourceMode, provenance, notes };
}

function csvField(value: number | string | null): string {
  if (value === null) return '';
  if (typeof value === 'number') return String(value);
  const text = /^[\s]*[=+\-@]|^[\r\n\t]/.test(value) ? `'${value}` : value;
  return `"${text.replaceAll('"', '""')}"`;
}

function slippageCsv(report: ReturnType<typeof auditSlippage>): string {
  const header = 'fill_id,timestamp_utc,pool_address,side,quantity,fill_price_usd,reference_timestamp_utc,reference_price_usd,slippage_bps,slippage_usd,fee_usd,total_cost_usd';
  const isoTime = (seconds: number) => new Date(seconds * 1000).toISOString();
  const matched = report.fills.map((fill) => [
    fill.id, isoTime(fill.timestamp), fill.poolAddress, fill.side,
    fill.quantity, fill.fillPriceUsd, isoTime(fill.referenceTimestamp), fill.referencePriceUsd,
    fill.slippageBps, fill.slippageCostUsd, fill.feeUsd, fill.feeUsd === null ? null : fill.totalCostUsd,
  ]);
  const unmatched = report.unmatchedFills.map((fill) => [
    fill.id, isoTime(fill.timestamp), fill.poolAddress, fill.side,
    fill.quantity, fill.fillPriceUsd, null, null, null, null, fill.feeUsd, null,
  ]);
  return [header, ...[...matched, ...unmatched].map((row) => row.map(csvField).join(','))].join('\r\n');
}

export function createApp(options: AppOptions = {}) {
  const snapshotOnly = options.snapshotOnly ?? process.env.NODE_ENV === 'test';
  const market = options.market ?? new CoinGeckoClient({
    apiKey: process.env.COINGECKO_API_KEY?.trim(),
    snapshotOnly,
  });
  const solana = options.solana ?? new SolanaClient({ rpcUrl: process.env.SOLANA_RPC_URL, snapshotOnly });
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use('/api', (_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  }, express.json({ limit: '32kb' }));

  app.get('/api/health', async (_request, response) => {
    const [pools, rpc] = await Promise.all([market.listPools(), solana.getStatus()]);
    response.json({
      status: 'ok',
      configuredMode: market.configuredMode,
      proConfigured: market.proConfigured,
      solanaRpcStatus: rpc.data.status,
      solanaSlot: rpc.data.slot,
      sourceMode: pools.sourceMode,
      provenance: [...pools.provenance, ...rpc.provenance],
      notes: [...(pools.notes ?? []), ...(rpc.notes ?? [])],
    });
  });

  app.get('/api/pools/solana', async (_request, response) => {
    const result = await market.listPools();
    response.json({
      pools: result.data,
      sampleWallets,
      sourceMode: result.sourceMode,
      provenance: result.provenance,
      notes: result.notes ?? [],
    });
  });

  app.post('/api/backtest', async (request, response) => {
    const { poolAddress, timeframe, limit, replayArchive, ...config } = backtestRequest.parse(request.body);
    const result = await market.getPoolCandles(poolAddress, timeframe, limit, replayArchive);
    const { pool, candles } = result.data;
    if (!candles.length) {
      response.status(422).json(errorEnvelope('No OHLCV history is available for this pool and interval.',
        'NO_HISTORY', result.sourceMode, result.provenance, result.notes));
      return;
    }

    const notes = [...(result.notes ?? [])];
    const observedReserveUsd = pool?.status === 'active' ? pool.liquidityUsd : null;
    const poolLiquidityUsd = config.poolLiquidityUsd ?? observedReserveUsd ?? 0;
    if (config.poolLiquidityUsd !== undefined) {
      notes.push('Candles without depth observations use the supplied USD liquidity assumption.');
    } else if (poolLiquidityUsd > 0 && candles.some((candle) => candle.liquidityUsd === undefined)) {
      notes.push('Candles without historical reserves use the observed pool reserve as a constant depth proxy.');
    } else if (!poolLiquidityUsd && candles.some((candle) => candle.liquidityUsd === undefined)) {
      notes.push('Candles with unavailable depth and no depth assumption cannot fill orders.');
    }
    const feeBps = config.feeBps ?? pool?.feeBps ?? 30;
    if (config.feeBps === undefined && pool?.feeBps == null) {
      notes.push('The fee tier is unavailable. The backtest uses a 30 bps per-side fee assumption.');
    }
    const output = runBacktest(candles, { ...config, feeBps, poolLiquidityUsd });
    response.json({
      pool,
      timeframe,
      ...output,
      assumptions: { feeBps, poolLiquidityUsd },
      sourceMode: result.sourceMode,
      provenance: result.provenance,
      notes,
    });
  });

  app.post('/api/wallet/audit', async (request, response) => {
    const { address } = z.object({ address: base58Key }).parse(request.body);
    const rpc = await solana.getWalletSummary(address);
    const { swaps, ...wallet } = rpc.data;
    const marketResult = await market.getWalletTrades(address, swaps);
    const { fills, references, observedCount } = marketResult.data;
    const report = auditSlippage(fills, references);
    const notes = [...(rpc.notes ?? []), ...(marketResult.notes ?? [])];
    if (report.unmatchedFills.length) {
      notes.push('Fills without a recent pre-fill reference are excluded from the slippage grade.');
    }
    if (report.unavailableFeeCount) {
      notes.push('Fee totals include known fees. Execution drag may be understated when fee values are unavailable.');
    }
    response.json({
      wallet,
      report,
      csv: slippageCsv(report),
      observedCount,
      rpcSourceMode: rpc.sourceMode,
      sourceMode: marketResult.sourceMode,
      provenance: [...rpc.provenance, ...marketResult.provenance],
      notes,
    });
  });

  app.post('/api/lp/plan', async (request, response) => {
    const { query, ...scenario } = lpRequest.parse(request.body);
    const result = await market.findPools(query);
    const pools = result.data.slice(0, 15).map((pool) => {
      const { kind, feeBps, volume24hUsd, liquidityUsd } = pool;
      const plan = kind !== 'unknown' && feeBps !== null && volume24hUsd !== null &&
        liquidityUsd !== null && liquidityUsd > 0
        ? planLp({ ...scenario, model: kind, feeBps, volume24hUsd, reserveUsd: liquidityUsd })
        : null;
      return { pool, plan };
    });
    const notes = [...(result.notes ?? [])];
    if (pools.some(({ plan }) => plan === null)) {
      notes.push('Fee projections require a supported pool model, a known fee tier, 24-hour volume, and positive USD reserves.');
    }
    response.json({ query, pools, sourceMode: result.sourceMode, provenance: result.provenance, notes });
  });

  app.get('/api/rwa/monitor', async (_request, response) => {
    const result = await market.getRwaAssets();
    const assets = result.data.map((asset) => ({
      ...asset,
      ...analyzeRwaParity({
        tokenPriceUsd: asset.tokenPriceUsd,
        benchmarkPriceUsd: asset.referencePriceUsd,
        liquidityUsd: asset.liquidityUsd,
        volume24hUsd: asset.volume24hUsd,
        poolPricesUsd: asset.poolPricesUsd,
      }),
    }));
    response.json({ assets, sourceMode: result.sourceMode, provenance: result.provenance, notes: result.notes ?? [] });
  });

  app.use('/api', (_request, response) => {
    response.status(404).json(errorEnvelope('API endpoint not found.', 'NOT_FOUND', 'SNAPSHOT'));
  });

  if (options.production ?? process.env.NODE_ENV === 'production') {
    const web = options.staticDirectory ?? fileURLToPath(new URL('../../web/dist/', import.meta.url));
    app.use(express.static(web, { index: false, immutable: false }));
    app.get('/{*page}', (_request, response, next) => {
      response.sendFile(resolve(web, 'index.html'), { maxAge: 0 }, (error) => {
        if (error) next(error);
      });
    });
  }

  const handleError: ErrorRequestHandler = (error, _request, response, next) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    if (error instanceof z.ZodError) {
      const issues = error.issues.map(({ path, message }) => `${path.join('.') || 'request'}: ${message}`);
      response.status(400).json(errorEnvelope(issues.join(' | '), 'INVALID_INPUT', 'SNAPSHOT'));
      return;
    }
    if (error?.type === 'entity.parse.failed' || error?.type === 'entity.too.large') {
      const oversized = error.type === 'entity.too.large';
      response.status(oversized ? 413 : 400).json(errorEnvelope(
        oversized ? 'Request exceeds 32 kB.' : 'Request must contain valid JSON.', 'INVALID_BODY', 'SNAPSHOT'));
      return;
    }
    response.status(500).json(errorEnvelope('The request could not be completed.', 'INTERNAL_ERROR', 'SNAPSHOT'));
  };
  app.use(handleError);
  return app;
}

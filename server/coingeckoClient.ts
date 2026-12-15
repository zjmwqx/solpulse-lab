import {
  SOL_MINT, SOL_USDC_RAYDIUM, sampleWallets,
  type DataResult, type Pool, type PoolKind, type Provenance, type RpcSwap,
  type RwaAsset, type SourceMode,
} from '../shared/market.js';
import type { Candle } from '../shared/quant/backtest.js';
import type { ReferenceCandle, SwapFill } from '../shared/quant/slippage.js';
import { marketSnapshots } from './snapshots.js';

const PRO_BASE = 'https://pro-api.coingecko.com/api/v3';
const PUBLIC_BASE = 'https://api.coingecko.com/api/v3';
const TERMINAL_BASE = 'https://api.geckoterminal.com/api/v2';
const SOLANA = '/networks/solana';
const LIBRA_MINT = 'Bo9jh3wsmcC2AjakLWzNmKJ3SgtZmXEcSaW7L2FAvUsU';
const DEPLETED_LIBRA_POOL = '5WnoW6yy2cKNceFWgJP6FQfUPQzZiU3CEPvvAbAKrSmr';
const ORCA_SOL_USDC = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const RAYDIUM_CLMM_SOL_USDC = '3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv';
const METEORA_SOL_USDC = '5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6';
const CURATED_PAIR = [SOL_USDC_RAYDIUM, ORCA_SOL_USDC, RAYDIUM_CLMM_SOL_USDC, METEORA_SOL_USDC];
const SAMPLE_ADDRESSES = new Set<string>(sampleWallets.map(wallet => wallet.address));
const SUMMARY_TTL = 60_000;
const COIN_IDS = [
  ['NVDAx', 'NVIDIA xStock', 'nvidia-xstock', 'NVDA', 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh'],
  ['TSLAx', 'Tesla xStock', 'tesla-xstock', 'TSLA', 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB'],
  ['QQQx', 'Nasdaq xStock', 'nasdaq-xstock', 'QQQ', 'Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ'],
  ['CRCLx', 'Circle xStock', 'circle-xstock', 'CRCL', 'XsueG8BtpquVJX9LVLLEGuViXUungE6WmK5YZ3p3bd1'],
] as const;
const BARS = { minute: 60, hour: 3600, day: 86_400 } as const;

type LiveMode = Exclude<SourceMode, 'SNAPSHOT'>;
type Timeframe = keyof typeof BARS;

interface ReadResult {
  value: unknown;
  item: Provenance;
}
interface CacheRecord {
  result: ReadResult;
  expires: number;
}
interface RequestScope {
  provenance: Provenance[];
  forceSnapshot?: boolean;
}
interface MarketSwap extends RpcSwap {
  fromPriceUsd?: number;
  toPriceUsd?: number;
}

export interface CoinGeckoOptions {
  apiKey?: string;
  fetcher?: typeof fetch;
  now?: () => number;
  snapshotOnly?: boolean;
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const string = (value: unknown): string => typeof value === 'string' ? value : '';
const num = (value: unknown): number | null => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const nonNegative = (value: unknown): number | null => {
  const parsed = num(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
};
const positive = (value: unknown): number | null => {
  const parsed = num(value);
  return parsed !== null && parsed > 0 ? parsed : null;
};
const pairContains = (pool: Pool, first: string, second: string) =>
  (pool.baseMint === first && pool.quoteMint === second) || (pool.baseMint === second && pool.quoteMint === first);
const iso = (timestamp: number): string => new Date(timestamp).toISOString();

function kindFor(dex: string): PoolKind {
  if (/meteora(?:-dlmm)?$/.test(dex)) return 'dlmm';
  if (/clmm|orca|whirlpool/.test(dex)) return 'clmm';
  if (['raydium', 'raydium-cpmm', 'pumpswap'].includes(dex)) return 'constant_product';
  return 'unknown';
}

function normalizePool(value: unknown, sourceMode: SourceMode): Pool | null {
  const item = record(value);
  if (!string(item.id).startsWith('solana_')) return null;
  const attributes = record(item.attributes);
  const address = string(attributes.address);
  const name = string(attributes.name);
  if (!address || !name) return null;

  const relationships = record(item.relationships);
  const related = (key: string) => string(record(record(relationships[key]).data).id);
  const dex = related('dex');
  const liquidityUsd = nonNegative(attributes.reserve_in_usd);
  const volume24hUsd = nonNegative(record(attributes.volume_usd).h24);
  const statedFee = nonNegative(attributes.pool_fee_percentage ?? attributes.fee_percentage);
  const namedFee = nonNegative(name.match(/\s([\d.]+)%$/)?.[1]);
  const percentage = statedFee ?? namedFee;
  return {
    address,
    name,
    dex,
    baseMint: related('base_token').replace(/^solana_/, ''),
    quoteMint: related('quote_token').replace(/^solana_/, ''),
    priceUsd: positive(attributes.base_token_price_usd),
    quotePriceUsd: positive(attributes.quote_token_price_usd),
    liquidityUsd,
    volume24hUsd,
    feeBps: percentage !== null ? percentage * 100 : null,
    kind: kindFor(dex),
    status: liquidityUsd !== null && liquidityUsd < 10 && volume24hUsd === 0 ? 'dead' : 'active',
    sourceMode,
  };
}

function normalizePools(result: ReadResult): Pool[] {
  const data = record(result.value).data;
  return (Array.isArray(data) ? data : [data]).flatMap(item => {
    const pool = normalizePool(item, result.item.sourceMode);
    return pool ? [pool] : [];
  });
}

function parseCandles(payload: unknown, timeframe: Timeframe, asOf: number): Candle[] {
  const data = record(record(payload).data);
  const values = array(record(data.attributes).ohlcv_list);
  const candles = new Map<number, Candle>();
  for (const value of values) {
    const [timestamp, open, high, low, close, volume] = array(value).map(nonNegative);
    if (timestamp == null || open == null || high == null || low == null || close == null
      || !Number.isInteger(timestamp) || timestamp + BARS[timeframe] > asOf
      || low > Math.min(open, close) || high < Math.max(open, close)) continue;
    candles.set(timestamp, { timestamp, open, high, low, close, volume: volume ?? undefined });
  }
  return [...candles.values()].sort((first, second) => first.timestamp - second.timestamp);
}

function uniquePools(pools: Pool[]): Pool[] {
  return [...new Map(pools.map(pool => [pool.address, pool])).values()];
}

function parseMarketSwaps(payload: unknown, address: string, poolAddress: string | null): MarketSwap[] {
  return array(record(payload).data).flatMap(value => {
    const attributes = record(record(value).attributes);
    const wallet = string(attributes.tx_from_address);
    if ((wallet && wallet !== address) || (poolAddress && !wallet) || attributes.is_anomalous === true) return [];
    const id = string(attributes.tx_hash);
    const timestamp = Math.floor(Date.parse(string(attributes.block_timestamp)) / 1000);
    const fromMint = string(attributes.from_token_address);
    const toMint = string(attributes.to_token_address);
    const fromAmount = positive(attributes.from_token_amount);
    const toAmount = positive(attributes.to_token_amount);
    if (!id || !Number.isFinite(timestamp) || !fromMint || !toMint || fromAmount === null || toAmount === null) return [];
    const fromUsd = positive(attributes.price_from_in_usd);
    const toUsd = positive(attributes.price_to_in_usd);
    return [{
      id, timestamp, fromMint, toMint, fromAmount, toAmount, feeSol: null,
      poolAddress: poolAddress ?? (string(attributes.pool_address).replace(/^solana_/, '') || null),
      fromPriceUsd: fromUsd ?? undefined, toPriceUsd: toUsd ?? undefined,
    }];
  });
}

export class CoinGeckoClient {
  readonly configuredMode: LiveMode;
  readonly proConfigured: boolean;
  private readonly apiKey: string;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private readonly snapshotOnly: boolean;
  private readonly cache = new Map<string, CacheRecord>();
  private readonly inFlight = new Map<string, Promise<ReadResult>>();
  private readonly throttle = new Map<string, number>();

  constructor(options: CoinGeckoOptions = {}) {
    this.apiKey = options.apiKey?.trim() ?? '';
    this.proConfigured = Boolean(this.apiKey);
    this.configuredMode = this.proConfigured ? 'LIVE_PRO' : 'LIVE_PUBLIC';
    this.fetcher = options.fetcher ?? fetch;
    this.now = options.now ?? Date.now;
    this.snapshotOnly = options.snapshotOnly ?? false;
  }

  private onchain(path: string): string {
    return this.proConfigured ? PRO_BASE + '/onchain' + path : TERMINAL_BASE + path;
  }

  private coins(path: string): string {
    return (this.proConfigured ? PRO_BASE : PUBLIC_BASE) + path;
  }

  private async fetchLive(endpoint: string, ttl: number): Promise<ReadResult> {
    const start = this.now();
    const origin = new URL(endpoint).origin;
    const mode: LiveMode = endpoint.startsWith(PRO_BASE + '/') ? 'LIVE_PRO' : 'LIVE_PUBLIC';
    const complete = (status: Provenance['status'], value: unknown = null): ReadResult => ({
      value,
      item: {
        endpoint, fetchedAt: iso(this.now()), latencyMs: Math.max(0, this.now() - start),
        sourceMode: mode, status,
      },
    });
    if ((this.throttle.get(origin) ?? 0) > start) return complete('rate_limited');

    try {
      const headers: Record<string, string> = { accept: 'application/json' };
      if (endpoint.startsWith(PRO_BASE + '/')) headers['x-cg-pro-api-key'] = this.apiKey;
      const response = await this.fetcher(endpoint, {
        headers, signal: AbortSignal.timeout(4500), redirect: 'error',
      });
      if (response.status === 429) {
        const retry = response.headers.get('retry-after');
        const asSeconds = num(retry);
        const retryDelay = asSeconds !== null
          ? asSeconds * 1000
          : retry ? Date.parse(retry) - this.now() : 15_000;
        const cooldown = Number.isFinite(retryDelay) ? Math.max(1000, retryDelay) : 15_000;
        this.throttle.set(origin, this.now() + Math.min(300_000, cooldown));
        return complete('rate_limited');
      }
      if (!response.ok) return complete('error');
      const value: unknown = await response.json();
      if (value === null || typeof value !== 'object') return complete('invalid');
      const result = complete('live', value);
      if (this.cache.size >= 256) {
        const oldest = this.cache.keys().next().value;
        if (oldest) this.cache.delete(oldest);
      }
      this.cache.set(endpoint, { result, expires: this.now() + ttl });
      return result;
    } catch {
      return complete('offline');
    }
  }

  private cachedLive(endpoint: string, ttl: number): Promise<ReadResult> {
    const cached = this.cache.get(endpoint);
    if (cached && cached.expires > this.now()) {
      return Promise.resolve({ ...cached.result, item: { ...cached.result.item, status: 'cached' } });
    }
    const pending = this.inFlight.get(endpoint);
    if (pending) return pending;
    const promise = this.fetchLive(endpoint, ttl).finally(() => this.inFlight.delete(endpoint));
    this.inFlight.set(endpoint, promise);
    return promise;
  }

  private async read(
    scope: RequestScope, endpoint: string, snapshotKeys: string[] = [], ttl = SUMMARY_TTL,
  ): Promise<ReadResult> {
    if (!this.snapshotOnly && !scope.forceSnapshot) {
      const live = await this.cachedLive(endpoint, ttl);
      scope.provenance.push(live.item);
      if (live.value !== null) return live;
      const cached = this.cache.get(endpoint);
      if (cached && this.now() - Date.parse(cached.result.item.fetchedAt) < 24 * 60 * 60 * 1000) {
        const result: ReadResult = {
          ...cached.result,
          item: { ...cached.result.item, status: 'snapshot', sourceMode: 'SNAPSHOT' },
        };
        scope.provenance.push(result.item);
        return result;
      }
    }

    for (const key of [endpoint, ...snapshotKeys]) {
      const snapshot = marketSnapshots[key];
      if (!snapshot) continue;
      const item: Provenance = {
        endpoint: key, fetchedAt: snapshot.fetchedAt, sourceMode: 'SNAPSHOT', latencyMs: 0, status: 'snapshot',
      };
      scope.provenance.push(item);
      return { value: snapshot.value, item };
    }

    const item: Provenance = {
      endpoint, fetchedAt: iso(this.now()), sourceMode: 'SNAPSHOT', latencyMs: 0, status: 'unsupported',
    };
    if (this.snapshotOnly || scope.forceSnapshot) scope.provenance.push(item);
    return { value: null, item };
  }


  private async poolSearch(scope: RequestScope, query: string): Promise<Pool[]> {
    const path = '/search/pools?query=' + encodeURIComponent(query);
    const publicKey = TERMINAL_BASE + path;
    const archiveAlias = /^qqqx$|^crclx$/i.test(query)
      ? [TERMINAL_BASE + '/search/pools?query=' + query.toLowerCase()]
      : [];
    return normalizePools(await this.read(scope, this.onchain(path), [publicKey, ...archiveAlias]));
  }

  private async poolDetails(scope: RequestScope, poolAddress: string): Promise<Pool | null> {
    const path = SOLANA + '/pools/' + encodeURIComponent(poolAddress);
    const result = await this.read(scope, this.onchain(path), [TERMINAL_BASE + path]);
    const pool = normalizePools(result).find(candidate => candidate.address === poolAddress);
    if (pool) return pool;
    const query = CURATED_PAIR.includes(poolAddress) ? 'SOL USDC'
      : poolAddress === DEPLETED_LIBRA_POOL ? LIBRA_MINT : null;
    return query ? (await this.poolSearch(scope, query)).find(candidate => candidate.address === poolAddress) ?? null : null;
  }

  async listPools(): Promise<DataResult<Pool[]>> {
    const scope: RequestScope = { provenance: [] };
    const trendingPath = SOLANA + '/trending_pools';
    const [pair, trending, depleted] = await Promise.all([
      this.poolSearch(scope, 'SOL USDC'),
      this.read(scope, this.onchain(trendingPath), [TERMINAL_BASE + trendingPath]),
      this.poolSearch(scope, LIBRA_MINT),
    ]);
    const curated = CURATED_PAIR.flatMap(address => {
      const pool = pair.find(candidate => candidate.address === address);
      return pool ? [pool] : [];
    });
    const archive = depleted.filter(pool => pool.address === DEPLETED_LIBRA_POOL || pool.status === 'dead');
    const active = [...curated, ...normalizePools(trending).slice(0, 10)];
    // Search rankings can drop depleted markets entirely. Keep the recorded observation
    // discoverable without replacing a current observation of the same pool.
    if (![...active, ...archive].some(pool => pool.address === DEPLETED_LIBRA_POOL)) {
      const recorded = await this.poolSearch({ ...scope, forceSnapshot: true }, LIBRA_MINT);
      const libra = recorded.find(pool => pool.address === DEPLETED_LIBRA_POOL && pool.status === 'dead');
      if (libra) archive.unshift(libra);
    }
    const data = uniquePools([...active, ...archive]);
    return {
      data, sourceMode: active.length && active.every(pool => pool.sourceMode === this.configuredMode)
        ? this.configuredMode : 'SNAPSHOT',
      provenance: scope.provenance,
      notes: [
        'Depleted pools remain in the universe. The dead label denotes under $10 of reported reserves and zero reported 24h volume.',
        ...(data.some(pool => pool.sourceMode === 'SNAPSHOT') ? ['Rows marked SNAPSHOT show historical observations.'] : []),
      ],
    };
  }

  private async rawCandles(
    scope: RequestScope, address: string, timeframe: Timeframe, token: 'base' | 'quote' = 'base', limit = 100,
  ): Promise<{ candles: Candle[]; item: Provenance }> {
    // GeckoTerminal and CoinGecko default to USD/base and a history window of their latest candles.
    const path = SOLANA + '/pools/' + encodeURIComponent(address) + '/ohlcv/' + timeframe;
    const suffix = token === 'quote' ? '?currency=usd&token=quote' : limit > 100 ? '?limit=' + limit : '';
    const archivedPath = token === 'quote' ? path + suffix : path;
    const result = await this.read(scope, this.onchain(path + suffix), [TERMINAL_BASE + path + suffix, TERMINAL_BASE + archivedPath], 35_000);
    return {
      candles: parseCandles(result.value, timeframe, Date.parse(result.item.fetchedAt) / 1000),
      item: result.item,
    };
  }

  async getPoolCandles(
    poolAddress: string, timeframe: 'hour' | 'day', limit: number, replayArchive = false,
  ): Promise<DataResult<{ pool: Pool | null; candles: Candle[] }>> {
    const scope: RequestScope = { provenance: [], forceSnapshot: replayArchive };
    const [history, pool] = await Promise.all([
      this.rawCandles(scope, poolAddress, timeframe, 'base', limit),
      this.poolDetails(scope, poolAddress),
    ]);
    const candles = history.candles.slice(-limit);
    const notes: string[] = [];
    const last = candles.at(-1);
    if (pool?.status === 'dead' && last) {
      const timestamp = last.timestamp + BARS[timeframe];
      candles.push({
        timestamp, open: last.close, high: last.close, low: last.close, close: last.close,
        volume: 0, liquidityUsd: 0,
      });
      notes.push('A modeled terminal execution bar sets depth to zero after the real candles because the pool has under $10 of observed reserves and no reported 24h volume. It carries the last observed close. Earlier bars require a user-imposed historical depth assumption.');
    }
    if (history.item.sourceMode === 'SNAPSHOT') notes.push('OHLCV is from the archived provider response when available.');
    if (candles.length < limit) notes.push('The source returned fewer complete OHLCV bars than requested.');
    return {
      data: { pool, candles }, sourceMode: pool?.sourceMode === 'SNAPSHOT' || !candles.length
        ? 'SNAPSHOT' : history.item.sourceMode,
      provenance: scope.provenance, notes,
    };
  }

  private async venueFees(scope: RequestScope, pools: Pool[]): Promise<Map<string, number>> {
    const addresses = new Set(pools.filter(pool => pool.feeBps === null).map(pool => pool.address));
    const missingRaydium = [SOL_USDC_RAYDIUM, RAYDIUM_CLMM_SOL_USDC].some(address => addresses.has(address));
    const ray = 'https://api-v3.raydium.io/pools/info/ids?ids=' + [SOL_USDC_RAYDIUM, RAYDIUM_CLMM_SOL_USDC].join(',');
    const orca = 'https://api.orca.so/v2/solana/pools/' + ORCA_SOL_USDC;
    const meteora = 'https://dlmm.datapi.meteora.ag/pools/' + METEORA_SOL_USDC;
    const [raydiumResult, orcaResult, meteoraResult] = await Promise.all([
      missingRaydium ? this.read(scope, ray, [], 300_000) : null,
      addresses.has(ORCA_SOL_USDC) ? this.read(scope, orca, [], 300_000) : null,
      addresses.has(METEORA_SOL_USDC) ? this.read(scope, meteora, [], 300_000) : null,
    ]);
    const fees = new Map<string, number>();
    for (const value of array(record(raydiumResult?.value).data)) {
      const item = record(value);
      const feeRate = nonNegative(item.feeRate);
      if (feeRate !== null) fees.set(string(item.id), feeRate * 10_000);
    }
    const orcaFee = nonNegative(record(record(orcaResult?.value).data).feeRate);
    if (orcaFee !== null) fees.set(ORCA_SOL_USDC, orcaFee / 100);
    const meteoraFee = nonNegative(record(record(meteoraResult?.value).pool_config).base_fee_pct);
    if (meteoraFee !== null) fees.set(METEORA_SOL_USDC, meteoraFee * 100);
    return fees;
  }

  async findPools(query: string): Promise<DataResult<Pool[]>> {
    const scope: RequestScope = { provenance: [] };
    const canonical = query.trim().replace(/\s*\/\s*/g, ' ');
    const entries = await this.poolSearch(scope, /^sol usdc$/i.test(canonical) ? 'SOL USDC' : canonical);
    const requestedPair = query.trim().split(/\s*\/\s*/).map(part => part.toUpperCase());
    const candidates = entries.filter(pool => {
      if (!/^(raydium|orca|meteora)/.test(pool.dex)) return false;
      if (requestedPair.length !== 2) return true;
      const symbols = pool.name.toUpperCase().split(/\s*\/\s*/).map(part => part.split(' ')[0]);
      return symbols.includes(requestedPair[0]) && symbols.includes(requestedPair[1]);
    });
    const fees = await this.venueFees(scope, candidates);
    const data = candidates.sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0)).map(pool => ({
      ...pool, feeBps: pool.feeBps ?? fees.get(pool.address) ?? null,
    }));
    return {
      data,
      sourceMode: data.length && data.every(pool => pool.sourceMode === this.configuredMode)
        && !scope.provenance.some(item => item.status === 'snapshot') ? this.configuredMode : 'SNAPSHOT',
      provenance: scope.provenance,
      notes: [
        'Fee APR uses reported 24h volume, USD reserves and the published fee tier. It assumes current volume, depth and fees repeat.',
        'DLMM uses the published base fee. Dynamic fees, protocol share, incentives and time out of range can change realized fees.',
      ],
    };
  }

  private async recentPoolSwaps(scope: RequestScope, address: string, poolAddress: string): Promise<MarketSwap[]> {
    const path = SOLANA + '/pools/' + encodeURIComponent(poolAddress) + '/trades';
    const result = await this.read(scope, this.onchain(path), [TERMINAL_BASE + path], 25_000);
    return parseMarketSwaps(result.value, address, poolAddress);
  }

  async getWalletTrades(address: string, observedSwaps: readonly RpcSwap[] = []) {
    const result = await this.walletReport(address, observedSwaps, { provenance: [] });
    if (this.snapshotOnly || !SAMPLE_ADDRESSES.has(address) || result.data.references.length) return result;
    const replay = await this.walletReport(address, [], { provenance: [], forceSnapshot: true });
    if (!replay.data.references.length) return result;
    return {
      ...replay,
      provenance: [...result.provenance, ...replay.provenance],
      notes: [
        'The recent live sample has no usable benchmark. This sample replays archived trades and matching archived candles.',
        ...(replay.notes ?? []),
      ],
    };
  }

  private async walletReport(
    address: string, observedSwaps: readonly RpcSwap[], scope: RequestScope,
  ): Promise<DataResult<{ fills: SwapFill[]; references: ReferenceCandle[]; observedCount: number }>> {
    let marketSwaps: MarketSwap[] = [];
    if (this.proConfigured && !scope.forceSnapshot) {
      const path = SOLANA + '/wallets/' + encodeURIComponent(address) + '/trades';
      const result = await this.read(scope, this.onchain(path), [], 25_000);
      marketSwaps = parseMarketSwaps(result.value, address, null);
    }
    if (!marketSwaps.length && SAMPLE_ADDRESSES.has(address)) {
      marketSwaps = await this.recentPoolSwaps(scope, address, SOL_USDC_RAYDIUM);
      if (marketSwaps.length && scope.provenance.some(item => item.status === 'snapshot' && item.endpoint.endsWith('/trades'))) {
        scope.forceSnapshot = true;
        observedSwaps = [];
      }
    } else if (!this.proConfigured && observedSwaps.length) {
      const observed = new Set(observedSwaps.map(swap => swap.id));
      const candidatePools = [...new Set(observedSwaps.flatMap(swap => swap.poolAddress ? [swap.poolAddress] : []))].slice(0, 2);
      const recent = await Promise.all(candidatePools.map(pool => this.recentPoolSwaps(scope, address, pool)));
      marketSwaps = recent.flat().filter(swap => observed.has(swap.id));
    }

    // A provider row is pool-specific. RPC-only swaps require an unambiguous pool and wallet-owned swap amounts.
    const feeBySignature = new Map(observedSwaps.map(swap => [swap.id, swap.feeSol]));
    const candidates = [
      ...marketSwaps.map(swap => ({ ...swap, feeSol: feeBySignature.get(swap.id) ?? null })),
      ...observedSwaps,
    ].sort((a, b) => b.timestamp - a.timestamp);
    const unique = new Map<string, MarketSwap>();
    for (const candidate of candidates) {
      if (!candidate.poolAddress || unique.has(candidate.id)) continue;
      unique.set(candidate.id, candidate);
    }

    const fills: SwapFill[] = [];
    const references: ReferenceCandle[] = [];
    const poolInfo = new Map<string, Promise<Pool | null>>();
    const series = new Map<string, Promise<{ candles: Candle[]; item: Provenance }>>();
    const readStock = (poolAddress: string) => {
      let pending = poolInfo.get(poolAddress);
      if (!pending) {
        pending = this.poolDetails(scope, poolAddress);
        poolInfo.set(poolAddress, pending);
      }
      return pending;
    };
    const reference = async (poolAddress: string, token: 'base' | 'quote', timestamp: number) => {
      for (const step of ['minute', 'hour'] as const) {
        const key = [poolAddress, step, token].join('/');
        let history = series.get(key);
        if (!history) {
          history = this.rawCandles(scope, poolAddress, step, token);
          series.set(key, history);
        }
        const { candles } = await history;
        const candle = candles.slice().reverse().find(bar => bar.timestamp + BARS[step] <= timestamp && bar.close > 0);
        if (candle && timestamp - (candle.timestamp + BARS[step]) <= BARS[step]) {
          return { timestamp: candle.timestamp + BARS[step], close: candle.close, poolAddress };
        }
      }
      return null;
    };

    // Limit both the number of audited fills and unique pool calls for a bounded upstream budget.
    const admittedPools = new Set<string>();
    for (const swap of [...unique.values()].slice(0, 12)) {
      const addressOfPool = swap.poolAddress;
      if (!addressOfPool || (admittedPools.size >= 3 && !admittedPools.has(addressOfPool))) continue;
      admittedPools.add(addressOfPool);
      const pool = await readStock(addressOfPool);
      if (!pool || !pairContains(pool, swap.fromMint, swap.toMint)) continue;
      const side = swap.toMint === pool.baseMint ? 'buy' : 'sell';
      const quantity = side === 'buy' ? swap.toAmount : swap.fromAmount;
      const quoteAmount = side === 'buy' ? swap.fromAmount : swap.toAmount;
      const observedQuote = side === 'buy' ? swap.fromPriceUsd : swap.toPriceUsd;
      const [baseReference, quoteReference] = await Promise.all([
        reference(pool.address, 'base', swap.timestamp),
        observedQuote === undefined ? reference(pool.address, 'quote', swap.timestamp) : null,
      ]);
      const quoteUsd = observedQuote ?? quoteReference?.close;
      if (quoteUsd === undefined) continue;
      const fillPriceUsd = quoteAmount * quoteUsd / quantity;
      if (!Number.isFinite(fillPriceUsd) || fillPriceUsd <= 0) continue;
      const solUsd = pool.baseMint === SOL_MINT ? baseReference?.close
        : pool.quoteMint === SOL_MINT ? quoteUsd : undefined;
      fills.push({
        id: swap.id, timestamp: swap.timestamp, side, quantity, fillPriceUsd,
        feeUsd: swap.feeSol === null || solUsd === undefined ? null : swap.feeSol * solUsd,
        poolAddress: pool.address,
      });
      if (baseReference && !references.some(item => item.poolAddress === pool.address && item.timestamp === baseReference.timestamp)) {
        references.push(baseReference);
      }
    }

    const observedCount = new Set(candidates.map(swap => swap.id)).size;
    return {
      data: { fills, references, observedCount },
      sourceMode: scope.provenance.some(item => item.sourceMode === 'SNAPSHOT' && item.status === 'snapshot')
        || (!fills.length && !scope.provenance.some(item => item.status === 'live' || item.status === 'cached'))
        ? 'SNAPSHOT' : this.configuredMode,
      provenance: scope.provenance,
      notes: [
        'Benchmarks use the latest fully closed, same-pool base-asset USD candle observable before the fill. Minute bars are preferred, followed by hourly bars.',
        'Fill prices use exact swap quantities and the quote token’s USD mark. Auditable fills require a verified pool and both swap legs.',
        'Known fees reflect attributable Solana transaction fees. Pool fees embedded in the fill price are counted in execution slippage.',
        ...(observedCount > fills.length ? ['Some observed swaps lack a verified pool or USD conversion and are outside the priced sample.'] : []),
        ...(scope.forceSnapshot ? ['Archived sample trades are compared with archived market references.'] : []),
        ...(!observedCount ? ['No supported recent swaps were observed for this address.'] : []),
      ],
    };
  }

  async getRwaAssets(): Promise<DataResult<RwaAsset[]>> {
    const scope: RequestScope = { provenance: [] };
    const coinsPath = '/coins/markets?vs_currency=usd&ids=' + COIN_IDS.map(item => item[2]).join(',');
    const publicMarkets = this.read(scope, this.coins(coinsPath), [PUBLIC_BASE + coinsPath]);
    const rwaMarkets = this.proConfigured
      ? this.read(scope, this.coins('/rwas/markets?vs_currency=usd'), [], 300_000)
      : Promise.resolve(null);

    const assets = await Promise.all(COIN_IDS.map(async ([symbol, name, id, ticker, tokenMint]) => {
      const quoteEndpoint = 'https://query1.finance.yahoo.com/v8/finance/chart/' + ticker + '?interval=1d&range=5d';
      const [markets, rwas, searched, quote] = await Promise.all([
        publicMarkets, rwaMarkets,
        this.poolSearch(scope, symbol),
        this.read(scope, quoteEndpoint, [], 300_000),
      ]);
      const deepest = searched.filter(pool => pool.baseMint === tokenMint || pool.quoteMint === tokenMint)
        .sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0));
      const priceOf = (pool: Pool) => pool.baseMint === tokenMint ? pool.priceUsd : pool.quotePriceUsd;
      const pool = deepest.find(candidate => priceOf(candidate) !== null);
      const rwasRows = Array.isArray(rwas?.value) ? rwas.value : array(record(rwas?.value).data);
      const listed = [...rwasRows, ...array(markets.value)].map(record).find(item => item.id === id);
      const coinPath = '/coins/' + id;
      const coin = !pool && !listed
        ? await this.read(scope, this.coins(coinPath), [PUBLIC_BASE + coinPath], 300_000)
        : null;
      const coinPayload = record(coin?.value);
      const quoteMeta = record(record(array(record(record(quote.value).chart).result)[0]).meta);
      const reference = quoteMeta.currency === 'USD' && quoteMeta.symbol === ticker
        ? positive(quoteMeta.regularMarketPrice) : null;
      const asOf = positive(quoteMeta.regularMarketTime);
      const price = pool ? priceOf(pool) : positive(listed?.current_price)
        ?? positive(record(record(coinPayload.market_data).current_price).usd);
      const pricePath = '/search/pools?query=' + encodeURIComponent(symbol);
      const poolAsOf = scope.provenance.slice().reverse().find(item => item.endpoint.toLowerCase().endsWith(pricePath.toLowerCase())
        && item.sourceMode === pool?.sourceMode && ['live', 'cached', 'snapshot'].includes(item.status))?.fetchedAt;
      return {
        symbol, name, tokenMint,
        poolAddress: pool?.address ?? null,
        tokenPriceUsd: price,
        referencePriceUsd: reference,
        liquidityUsd: pool?.liquidityUsd ?? null,
        volume24hUsd: pool?.volume24hUsd ?? null,
        referenceAsOf: asOf !== null ? iso(asOf * 1000) : null,
        tokenPriceAsOf: pool ? poolAsOf ?? null : string(listed?.last_updated ?? coinPayload.last_updated) || null,
        basis: pool ? 'Deepest observed Solana pool vs regular-session US equity quote'
          : 'CoinGecko cross-venue token mark vs regular-session US equity quote',
        poolPricesUsd: deepest.slice(0, 5).flatMap(candidate => {
          const value = priceOf(candidate);
          return value === null ? [] : [value];
        }),
      };
    }));
    return {
      data: assets,
      sourceMode: scope.provenance.some(item => item.status === 'snapshot')
        || !assets.some(asset => asset.tokenPriceUsd !== null) ? 'SNAPSHOT' : this.configuredMode,
      provenance: scope.provenance,
      notes: [
        'Parity compares token USD prices with regular-session US equity quotes under a 1:1 share assumption. The benchmark can be stale outside market hours.',
        'Pool dispersion is the spread across observed pool price marks. It is distinct from a bid–ask quote.',
        'Liquidity and volume refer to the deepest observed Solana pool. Without a pool observation, those fields are unavailable.',
      ],
    };
  }
}


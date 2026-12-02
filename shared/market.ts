export type SourceMode = 'LIVE_PRO' | 'LIVE_PUBLIC' | 'SNAPSHOT';

export type ProvenanceStatus = 'live' | 'cached' | 'snapshot' | 'rate_limited' | 'offline' | 'unsupported' | 'invalid' | 'error';

export interface Provenance {
  endpoint: string;
  fetchedAt: string;
  sourceMode: SourceMode;
  latencyMs: number;
  status: ProvenanceStatus;
}

export interface DataResult<T> {
  data: T;
  sourceMode: SourceMode;
  provenance: Provenance[];
  notes?: string[];
}

export type PoolKind = 'constant_product' | 'clmm' | 'dlmm' | 'unknown';

export interface Pool {
  address: string;
  name: string;
  dex: string;
  baseMint: string;
  quoteMint: string;
  priceUsd: number | null;
  quotePriceUsd: number | null;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  feeBps: number | null;
  kind: PoolKind;
  status: 'active' | 'dead';
  sourceMode: SourceMode;
}

export interface RpcSwap {
  id: string;
  timestamp: number;
  poolAddress: string | null;
  fromMint: string;
  toMint: string;
  fromAmount: number;
  toAmount: number;
  feeSol: number | null;
}

export interface RwaAsset {
  symbol: string;
  name: string;
  tokenMint: string;
  poolAddress: string | null;
  tokenPriceUsd: number | null;
  referencePriceUsd: number | null;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  referenceAsOf: string | null;
  tokenPriceAsOf: string | null;
  basis: string;
  poolPricesUsd: number[];
}

export const sampleWallets = [
  { address: '5dCnoS4muwRs7zugBwfBsgQFk8yTjYBdDWq1WZtmsvcm', label: 'Raydium trader 01' },
  { address: 'FkaLnX17cXZGyeu3kZGdHCNdFMJJzBrPPYvd18B3MZp', label: 'Raydium trader 02' },
  { address: 'eUwUeqKueB2kCUjmznww86te5cbTGqttAzD36BstWoJ', label: 'Raydium trader 03' },
] as const;

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
export const SOL_USDC_RAYDIUM = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';

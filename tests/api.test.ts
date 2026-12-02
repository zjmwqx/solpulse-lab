import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { sampleWallets, SOL_USDC_RAYDIUM } from '../shared/market.js';

const app = createApp({ snapshotOnly: true, production: false });

function expectSnapshot(body: { sourceMode?: string; provenance?: unknown[] }) {
  expect(body.sourceMode).toBe('SNAPSHOT');
  expect(body.provenance?.length).toBeGreaterThan(0);
  expect(body.provenance?.[0]).toEqual(expect.objectContaining({
    endpoint: expect.any(String),
    fetchedAt: expect.any(String),
    sourceMode: expect.any(String),
    latencyMs: expect.any(Number),
    status: expect.any(String),
  }));
}

describe('SolPulse API using recorded fixtures', () => {
  it('returns a JSON health status and source diagnostics', async () => {
    const { body } = await request(app).get('/api/health').expect('Content-Type', /json/).expect(200);
    expectSnapshot(body);
    expect(body.status).toBe('ok');
    expect(body.proConfigured).toBeTypeOf('boolean');
    expect(body.solanaRpcStatus).toMatch(/ok|unavailable/);
  });

  it('lists active and dead pools alongside three public example addresses', async () => {
    const { body } = await request(app).get('/api/pools/solana').expect(200);
    expectSnapshot(body);
    expect(body.pools).toEqual(expect.arrayContaining([
      expect.objectContaining({ address: SOL_USDC_RAYDIUM, status: 'active' }),
      expect.objectContaining({ status: 'dead', sourceMode: 'SNAPSHOT' }),
    ]));
    expect(body.sampleWallets).toEqual(sampleWallets);
  });

  it('returns a reproducible, fee-aware backtest and chronological series', async () => {
    const payload = {
      poolAddress: SOL_USDC_RAYDIUM, strategy: 'momentum_breakout', initialCapitalUsd: 10_000,
      orderSizeUsd: 1_000, feeBps: 30, lookback: 8, timeframe: 'hour', limit: 100,
    };
    const { body } = await request(app).post('/api/backtest').send(payload).expect(200);
    expectSnapshot(body);
    expect(body.assumptions.feeBps).toBe(30);
    expect(body.equityCurve.length).toBeGreaterThan(8);
    expect(body.drawdownSeries).toHaveLength(body.equityCurve.length);
    expect(body.drawdownSeries.every(({ drawdown }: { drawdown: number }) => drawdown <= 0)).toBe(true);
    expect(body.equityCurve.at(-1).equityUsd).toBeCloseTo(body.metrics.endingEquityUsd, 8);
    expect(body.trades).toHaveLength(body.metrics.tradeCount);
    const rerun = await request(app).post('/api/backtest').send(payload).expect(200);
    expect(rerun.body.metrics).toEqual(body.metrics);
    expect(rerun.body.trades).toEqual(body.trades);
  });

  it('retains depleted OHLCV and distinguishes modeled depth from observed prices', async () => {
    const { body: catalog } = await request(app).get('/api/pools/solana').expect(200);
    const depleted = catalog.pools.find(({ name, status }: { name: string; status: string }) =>
      status === 'dead' && /^LIBRA \/ SOL/.test(name),
    );
    expect(depleted).toBeDefined();
    const { body } = await request(app).post('/api/backtest').send({
      poolAddress: depleted.address, strategy: 'momentum_breakout', lookback: 2, timeframe: 'hour', limit: 100,
    }).expect(200);
    expectSnapshot(body);
    expect(body.assumptions.poolLiquidityUsd).toBe(0);
    expect(body.equityCurve.length).toBeGreaterThan(2);
    expect(body.trades).toEqual([]);
    expect(body.notes).toEqual(expect.arrayContaining([expect.stringContaining('modeled terminal execution bar')]));
  });

  it('returns a JSON and CSV wallet audit without inventing an RPC balance', async () => {
    const { body } = await request(app).post('/api/wallet/audit').send({ address: sampleWallets[0].address }).expect(200);
    expectSnapshot(body);
    expect(body.wallet.address).toBe(sampleWallets[0].address);
    expect(body.rpcSourceMode).toBe('SNAPSHOT');
    expect(body.observedCount).toBeGreaterThan(0);
    expect(body.report.fills.length).toBeGreaterThan(0);
    expect(body.csv).toMatch(/^fill_id,timestamp_utc,/);
    expect(body.csv.split('\r\n')).toHaveLength(1 + body.report.fills.length + body.report.unmatchedFills.length);
  });

  it('compares LP venue depth with the full shock grid and zero IL at spot', async () => {
    const { body } = await request(app).post('/api/lp/plan').send({ query: 'SOL/USDC', horizonDays: 30 }).expect(200);
    expectSnapshot(body);
    const plans = body.pools.filter(({ plan }: { plan: unknown }) => plan);
    expect(plans.length).toBeGreaterThanOrEqual(3);
    for (const { plan } of plans) {
      expect(plan.scenarios[0].shock).toBeCloseTo(-0.7);
      expect(plan.scenarios.at(-1).shock).toBeCloseTo(2);
      expect(plan.scenarios.find(({ shock }: { shock: number }) => shock === 0).impermanentLoss).toBeCloseTo(0);
      expect(plan.feeApr).toBeGreaterThanOrEqual(0);
    }
  });

  it('returns USD tokenized equity prices with an explicit benchmark basis', async () => {
    const { body } = await request(app).get('/api/rwa/monitor').expect(200);
    expectSnapshot(body);
    expect(body.assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ symbol: 'NVDAx', basis: expect.any(String), liquidityRisk: expect.any(String) }),
      expect.objectContaining({ symbol: 'TSLAx', basis: expect.any(String), liquidityRisk: expect.any(String) }),
    ]));
    expect(body.assets.some(({ tokenPriceUsd }: { tokenPriceUsd: number | null }) => tokenPriceUsd !== null)).toBe(true);
  });

  it('rejects invalid addresses, strategy controls, and malformed JSON', async () => {
    const invalidAddress = await request(app).post('/api/wallet/audit').send({ address: 'bad' }).expect(400);
    expect(invalidAddress.body).toMatchObject({ code: 'INVALID_INPUT', sourceMode: 'SNAPSHOT' });
    const fakeKey = await request(app).post('/api/wallet/audit').send({ address: '0'.repeat(32) }).expect(400);
    expect(fakeKey.body.code).toBe('INVALID_INPUT');
    await request(app).post('/api/backtest').send({
      poolAddress: SOL_USDC_RAYDIUM, strategy: 'momentum_breakout', stopLossPct: 2,
    }).expect(400);
    await request(app).post('/api/lp/plan').send({ lowerPriceRatio: 2 }).expect(400);
    const badBody = await request(app).post('/api/lp/plan').set('Content-Type', 'application/json').send('{').expect(400);
    expect(badBody.body.code).toBe('INVALID_BODY');
    const missing = await request(app).get('/api/missing').expect(404);
    expect(missing.body.code).toBe('NOT_FOUND');
  });
});

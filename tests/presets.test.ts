import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../server/app.js'
import { CoinGeckoClient } from '../server/coingeckoClient.js'
import { SOL_USDC_RAYDIUM, type Pool } from '../shared/market.js'

describe('backtest presets', () => {
  it('returns 90 complete daily SOL/USDC bars spanning 89 days', async () => {
    const app = createApp({ snapshotOnly: true })
    const { body } = await request(app).post('/api/backtest').send({
      poolAddress: SOL_USDC_RAYDIUM, strategy: 'momentum_breakout', lookback: 5, timeframe: 'day', limit: 90,
    }).expect(200)
    expect(body.timeframe).toBe('day')
    expect(body.equityCurve).toHaveLength(90)
    expect(body.equityCurve.at(-1).timestamp - body.equityCurve[0].timestamp).toBe(89 * 86_400)
  })

  it('preserves the recorded rugged replay when live search omits depleted pools', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ data: [] }))
    const market = new CoinGeckoClient({ fetcher })
    const app = createApp({ market })
    const { body: catalog } = await request(app).get('/api/pools/solana').expect(200)
    const pool = catalog.pools.find((pool: Pool) => pool.status === 'dead')
    expect(pool).toMatchObject({ name: expect.stringMatching(/^LIBRA \/ SOL/), sourceMode: 'SNAPSHOT' })
    expect(catalog.provenance).toContainEqual(expect.objectContaining({ status: 'snapshot' }))
    fetcher.mockClear()

    const { body } = await request(app).post('/api/backtest').send({
      poolAddress: pool.address, replayArchive: true, timeframe: 'hour', limit: 168,
      strategy: 'momentum_breakout', lookback: 2, poolLiquidityUsd: 5_000,
      initialCapitalUsd: 10_000, orderSizeUsd: 500, baseSlippageBps: 8, impactCoefficientBps: 2_000, stopLossPct: 0.08,
    }).expect(200)
    expect(fetcher).not.toHaveBeenCalled()
    expect(body.sourceMode).toBe('SNAPSHOT')
    expect(body.pool).toMatchObject({ address: pool.address, status: 'dead', sourceMode: 'SNAPSHOT' })
    expect(body.assumptions.poolLiquidityUsd).toBe(5_000)
    expect(body.openPosition).toBe(true)
    expect(body.notes).toContainEqual(expect.stringContaining('modeled terminal execution bar'))
  })
})

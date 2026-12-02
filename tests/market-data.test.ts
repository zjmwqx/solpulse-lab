import { describe, expect, it, vi } from 'vitest';
import { sampleWallets, SOL_MINT, USDC_MINT } from '../shared/market.js';
import { CoinGeckoClient } from '../server/coingeckoClient.js';

describe('CoinGecko data client', () => {
  it('replays an archived demo with matching archived benchmarks when the public feed has no attributable fills', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({
      data: [{
        attributes: {
          tx_hash: 'unattributed-fill',
          block_timestamp: '2026-12-02T12:30:00Z',
          from_token_address: SOL_MINT,
          to_token_address: USDC_MINT,
          from_token_amount: '1',
          to_token_amount: '72',
          price_to_in_usd: '1',
        },
      }],
    }));
    const client = new CoinGeckoClient({ fetcher });
    const result = await client.getWalletTrades(sampleWallets[0].address);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.sourceMode).toBe('SNAPSHOT');
    expect(result.data.fills.length).toBeGreaterThan(0);
    expect(result.data.references.length).toBeGreaterThan(0);
    expect(result.data.fills.every(fill => fill.id !== 'unattributed-fill')).toBe(true);
    expect(result.provenance).toEqual(expect.arrayContaining([
      expect.objectContaining({ endpoint: expect.stringContaining('/ohlcv/'), status: 'snapshot' }),
    ]));
  });

  it('sends the key only to CoinGecko Pro and attributes public benchmark requests independently', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json([]));
    const client = new CoinGeckoClient({ apiKey: 'fixture-key', fetcher });
    const result = await client.getRwaAssets();

    expect(fetcher.mock.calls.some(([url]) => String(url).includes('/rwas/markets'))).toBe(true);
    expect(fetcher.mock.calls.some(([url]) => String(url).startsWith('https://query1.finance.yahoo.com/'))).toBe(true);
    for (const [url, init] of fetcher.mock.calls) {
      const key = new Headers(init?.headers).get('x-cg-pro-api-key');
      expect(key).toBe(String(url).startsWith('https://pro-api.coingecko.com/') ? 'fixture-key' : null);
    }
    expect(result.provenance).toEqual(expect.arrayContaining([
      expect.objectContaining({ endpoint: expect.stringContaining('/rwas/markets'), sourceMode: 'LIVE_PRO' }),
      expect.objectContaining({ endpoint: expect.stringContaining('finance.yahoo.com'), sourceMode: 'LIVE_PUBLIC' }),
    ]));
  });
});

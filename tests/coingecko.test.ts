import { describe, expect, it } from 'vitest';
import { CoinGeckoClient } from '../server/coingeckoClient.js';
import { SOL_MINT, SOL_USDC_RAYDIUM, USDC_MINT } from '../shared/market.js';

const livePool = {
  id: 'solana_' + SOL_USDC_RAYDIUM,
  attributes: {
    address: SOL_USDC_RAYDIUM, name: 'SOL / USDC', reserve_in_usd: '1000000',
    base_token_price_usd: '100', quote_token_price_usd: '1',
    volume_usd: { h24: '200000' }, pool_fee_percentage: '0.25',
  },
  relationships: {
    base_token: { data: { id: 'solana_' + SOL_MINT } },
    quote_token: { data: { id: 'solana_' + USDC_MINT } },
    dex: { data: { id: 'raydium' } },
  },
};

describe('CoinGecko transport and provenance', () => {
  it.each(['LIVE_PRO', 'LIVE_PUBLIC'] as const)('routes %s correctly and caches concurrent reads', async (mode) => {
    const pro = mode === 'LIVE_PRO';
    const testCredential = 'unit-test-placeholder';
    const calls: { url: string; credential: string | null }[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push({ url, credential: new Headers(init?.headers).get('x-cg-pro-api-key') });
      return Response.json({ data: url.includes('LIBRA') ? [] : [livePool] });
    };

    const client = new CoinGeckoClient({ apiKey: pro ? testCredential : undefined, fetcher });
    const [result, concurrent] = await Promise.all([client.listPools(), client.listPools()]);
    expect(result.data).toEqual(concurrent.data);
    expect(result.sourceMode).toBe(mode);
    expect(result.data[0]).toMatchObject({ feeBps: 25, kind: 'constant_product', sourceMode: mode });
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      const base = pro ? 'https://pro-api.coingecko.com/api/v3/onchain/' : 'https://api.geckoterminal.com/api/v2/';
      expect(call.url.startsWith(base)).toBe(true);
      expect(call.credential).toBe(pro ? testCredential : null);
    }
    expect(JSON.stringify(result)).not.toContain(testCredential);
    const cached = await client.listPools();
    expect(calls).toHaveLength(3);
    expect(cached.provenance.every((event) => event.status === 'cached' || event.sourceMode === 'SNAPSHOT')).toBe(true);
  });

  it('labels rate-limited data and backs off further upstream calls', async () => {
    let calls = 0;
    const fetcher: typeof fetch = async () => {
      calls++;
      return new Response(null, { status: 429, headers: { 'retry-after': '60' } });
    };
    const client = new CoinGeckoClient({ fetcher });
    const response = await client.listPools();
    expect(response.sourceMode).toBe('SNAPSHOT');
    expect(response.data.length).toBeGreaterThan(0);
    expect(response.provenance.some(({ status }) => status === 'rate_limited')).toBe(true);
    expect(response.provenance.some(({ status, sourceMode }) => status === 'snapshot' && sourceMode === 'SNAPSHOT')).toBe(true);
    const initial = calls;
    await client.listPools();
    expect(calls).toBe(initial);
  });
});


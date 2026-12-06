import { afterEach, describe, expect, it, vi } from 'vitest';
import { SolanaClient } from '../server/solanaClient.js';
import { sampleWallets, SOL_MINT, SOL_USDC_RAYDIUM, USDC_MINT } from '../shared/market.js';

const owner = sampleWallets[0].address;
const raydium = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';

function balance(accountIndex: number, mint: string, amount: string, decimals: number) {
  return { accountIndex, mint, owner, uiTokenAmount: { amount, decimals, uiAmount: Number(amount) / 10 ** decimals } };
}

// Local jsonParsed fixtures use wire-format strings so the SDK must validate and convert the keys.
function swapTransaction(signature: string, version: number | 'legacy') {
  const accounts = [owner, SOL_USDC_RAYDIUM];
  return {
    version, slot: 123, blockTime: 1_800_000_000,
    transaction: {
      signatures: [signature],
      message: {
        recentBlockhash: '11111111111111111111111111111111',
        accountKeys: accounts.map((pubkey, index) => ({ pubkey, signer: index === 0, writable: true, source: 'transaction' })),
        instructions: [{ programId: raydium, accounts, data: '5uc7oSXmeRfemEcb6m4bnZm', stackHeight: 1 }],
        ...(version === 1 && { transactionConfig: {
          computeUnitLimit: 500082, heapSize: null, loadedAccountsDataSizeLimit: 67108864, priorityFee: 100000,
        } }),
      },
    },
    meta: {
      err: null, fee: 5000, preBalances: [10000, 10000], postBalances: [5000, 10000],
      preTokenBalances: [balance(0, SOL_MINT, '1000000000', 9), balance(1, USDC_MINT, '0', 6)],
      postTokenBalances: [balance(0, SOL_MINT, '0', 9), balance(1, USDC_MINT, '125000000', 6)],
    },
  };
}

type RpcReply = { result: unknown } | { error: { code: number; message: string } };
type RpcRequest = { id: string; method: string; params: [string, Record<string, unknown>] };

function eightSwaps(): Record<string, RpcReply> {
  const versions = [1, 'legacy', 0, 1, 'legacy', 0, 1, 1] as const;
  return Object.fromEntries(versions.map((version, index) => {
    const signature = `swap-${index}`;
    return [signature, { result: swapTransaction(signature, version) }];
  }));
}

function mockWalletRpc(
  transactions: Record<string, RpcReply>,
  intercept?: (request: RpcRequest | RpcRequest[]) => Response | undefined,
) {
  const batches: RpcRequest['params'][][] = [];
  const singles: string[] = [];
  function respond({ id, method, params }: RpcRequest) {
    let reply: RpcReply;
    switch (method) {
      case 'getBalance':
        reply = { result: { context: { slot: 123 }, value: 2_000_000_000 } };
        break;
      case 'getSignaturesForAddress':
        reply = { result: Object.keys(transactions).map(signature => ({ signature, err: null, memo: null, slot: 123 })) };
        break;
      case 'getTokenAccountsByOwner':
        reply = { result: { context: { slot: 123 }, value: [] } };
        break;
      case 'getTransaction':
        reply = transactions[params[0]];
        break;
      default:
        throw new Error('Unexpected RPC method ' + method);
    }
    return { jsonrpc: '2.0', id, ...reply };
  }
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body)) as RpcRequest | RpcRequest[];
    if (Array.isArray(request)) batches.push(request.map(item => item.params));
    else if (request.method === 'getTransaction') singles.push(request.params[0]);
    return intercept?.(request) ?? Response.json(Array.isArray(request) ? request.map(respond) : respond(request));
  });
  return { batches, singles };
}

afterEach(() => vi.unstubAllGlobals());

describe('wallet transaction version compatibility', () => {
  it('reads eight v1, legacy and v0 swaps in one HTTP batch with one provenance entry', async () => {
    const transactions = eightSwaps();
    const signatures = Object.keys(transactions);
    const { batches, singles } = mockWalletRpc(transactions);
    const client = new SolanaClient();
    const result = await client.getWalletSummary(owner);
    expect(batches).toEqual([signatures.map(signature => [
      signature, { commitment: 'confirmed', encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 },
    ])]);
    expect(singles).toEqual([]);
    const endpoint = 'https://api.mainnet-beta.solana.com/#getTransaction (batch)';
    expect(result.provenance.filter(item => item.endpoint.includes('#getTransaction')))
      .toMatchObject([{ endpoint, status: 'live', sourceMode: 'LIVE_PUBLIC' }]);
    expect(result.sourceMode).toBe('LIVE_PUBLIC');
    expect(result.notes).toBeUndefined();
    expect(result.data.swaps).toEqual(signatures.map(id => ({
      id, timestamp: 1_800_000_000, poolAddress: SOL_USDC_RAYDIUM, fromMint: SOL_MINT,
      toMint: USDC_MINT, fromAmount: 1, toAmount: 125, feeSol: 0.000005,
    })));
    const cached = await client.getWalletSummary(owner);
    expect(cached.provenance.find(item => item.endpoint === endpoint)?.status).toBe('cached');
    expect(batches).toHaveLength(1);
    expect(singles).toEqual([]);
  });

  it.each([
    { reason: 'HTTP 429', status: 'rate_limited', fail: () => new Response(null, { status: 429 }) },
    { reason: 'a transport error', status: 'offline', fail: () => { throw new TypeError('fetch failed'); } },
  ])('sends no individual requests after $reason on the batch', async ({ status, fail }) => {
    const { batches, singles } = mockWalletRpc(eightSwaps(), request => Array.isArray(request) ? fail() : undefined);
    const result = await new SolanaClient().getWalletSummary(owner);
    expect(batches.map(batch => batch.length)).toEqual([8]);
    expect(singles).toEqual([]);
    expect(result.provenance.filter(item => item.endpoint.includes('#getTransaction')))
      .toMatchObject([{ status, sourceMode: 'SNAPSHOT' }]);
    expect(result.sourceMode).toBe('SNAPSHOT');
    expect(result.data.swaps).toEqual([]);
    expect(result.notes).toContain('Transaction details unavailable for 8 of 8 recent successful signatures.');
  });

  it.each([
    { reason: 'RPC version rejection', first: { error: { code: -32015, message: 'Unsupported transaction version' } }, status: 'unsupported', unsupported: 2 },
    { reason: 'unknown wire version', first: { result: swapTransaction('first', 2) }, status: 'unsupported', unsupported: 2 },
    { reason: 'malformed transaction', first: { result: { ...swapTransaction('first', 1), slot: 'bad' } }, status: 'invalid', unsupported: 1 },
  ])('keeps readable siblings after a batch fails on a $reason', async ({ first, status, unsupported }) => {
    const { batches, singles } = mockWalletRpc({
      first,
      retained: { result: swapTransaction('retained', 1) },
      future: { result: swapTransaction('future', 2) },
      missing: { result: null },
      invalid: { result: { ...swapTransaction('invalid', 1), slot: 'invalid' } },
      limited: { error: { code: 429, message: 'Too many requests' } },
      legacy: { result: swapTransaction('legacy', 'legacy') },
    });
    const result = await new SolanaClient().getWalletSummary(owner);
    expect(batches.map(batch => batch.length)).toEqual([7]);
    expect(singles).toEqual(['first', 'retained', 'future', 'missing', 'invalid', 'limited', 'legacy']);
    expect(result.data.solBalance).toBe(2);
    expect(result.data.signatures).toHaveLength(7);
    expect(result.data.swaps.map(swap => swap.id)).toEqual(['retained', 'legacy']);
    expect(result.sourceMode).toBe('SNAPSHOT');
    const reads = result.provenance.filter(item => item.endpoint.endsWith('#getTransaction'));
    expect(reads.map(item => item.status)).toEqual([status, 'live', 'unsupported', 'live', 'invalid', 'rate_limited', 'live']);
    expect(result.notes).toContainEqual(expect.stringContaining(`5 of 7 recent successful signatures. ${unsupported} had an unsupported transaction version`));
  });

  it('stops serial recovery when the upstream returns HTTP 429', async () => {
    const transactions = eightSwaps();
    transactions['swap-1'] = { error: { code: -32015, message: 'Unsupported transaction version' } };
    const { batches, singles } = mockWalletRpc(transactions, request => {
      if (!Array.isArray(request) && request.method === 'getTransaction' && request.params[0] === 'swap-2') {
        return new Response(null, { status: 429 });
      }
    });
    const result = await new SolanaClient().getWalletSummary(owner);
    expect(batches.map(batch => batch.length)).toEqual([8]);
    expect(singles).toEqual(['swap-0', 'swap-1', 'swap-2']);
    expect(result.data.swaps.map(swap => swap.id)).toEqual(['swap-0']);
    expect(result.provenance.filter(item => item.endpoint.endsWith('#getTransaction')).map(item => item.status))
      .toEqual(['live', 'unsupported', 'rate_limited']);
    expect(result.notes).toContainEqual(expect.stringContaining('7 of 8 recent successful signatures. 1 had an unsupported transaction version'));
  });

  it('keeps sibling swaps when a parsed token amount is invalid', async () => {
    const malformed = swapTransaction('badAmount', 1);
    malformed.meta.preTokenBalances[0].uiTokenAmount.amount = 'bad';
    const { batches, singles } = mockWalletRpc({
      badAmount: { result: malformed },
      retained: { result: swapTransaction('retained', 1) },
    });
    const result = await new SolanaClient().getWalletSummary(owner);
    expect(batches.map(batch => batch.length)).toEqual([2]);
    expect(singles).toEqual([]);
    expect(result.data.swaps.map(swap => swap.id)).toEqual(['retained']);
    expect(result.provenance.filter(item => item.endpoint.includes('#getTransaction')))
      .toMatchObject([{ status: 'invalid', sourceMode: 'SNAPSHOT' }]);
    expect(result.notes).toContain('Transaction details unavailable for 1 of 2 recent successful signatures.');
  });

  it('reports a live null result separately from a readable transaction without swap evidence', async () => {
    const nonSwap = swapTransaction('nonSwap', 1);
    nonSwap.transaction.message.instructions = [];
    const { batches, singles } = mockWalletRpc({ missing: { result: null }, nonSwap: { result: nonSwap } });
    const result = await new SolanaClient().getWalletSummary(owner);
    expect(batches.map(batch => batch.length)).toEqual([2]);
    expect(singles).toEqual([]);
    expect(result.sourceMode).toBe('LIVE_PUBLIC');
    expect(result.data.swaps).toEqual([]);
    expect(result.notes).toEqual(['Transaction details unavailable for 1 of 2 recent successful signatures.']);
  });
});

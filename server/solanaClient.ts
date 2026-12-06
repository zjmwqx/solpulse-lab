import { createHash } from 'node:crypto';
import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  SolanaJSONRPCError,
  SolanaJSONRPCErrorCode,
  type ParsedTransactionWithMeta,
  type PartiallyDecodedInstruction,
  type TokenBalance,
} from '@solana/web3.js';
import { SOL_MINT, type DataResult, type Provenance, type RpcSwap } from '../shared/market.js';

export interface WalletSummary {
  address: string;
  solBalance: number | null;
  tokenAccounts: { mint: string; amount: number; decimals: number; accountCount: number }[];
  signatures: { signature: string; slot: number; blockTime: number | null; failed: boolean }[];
  swaps: RpcSwap[];
}

export interface SolanaClientOptions {
  rpcUrl?: string;
  snapshotOnly?: boolean;
  now?: () => number;
}

const SPL_TOKEN_PROGRAMS = [
  new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),
  new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'),
];
const RAYDIUM = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
const RAYDIUM_CLMM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
const ORCA = 'whirLbMiicVdio4qvUfM5KAg6Ct8Vwp8YzGff3uctyCc';
const METEORA = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo';
const JUPITER = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

const instructionNames = [
  'swap', 'swap_v2', 'swap2', 'swap_exact_out', 'swap_exact_out2', 'swap_with_price_impact',
  'route', 'shared_accounts_route', 'route_with_token_ledger', 'shared_accounts_route_with_token_ledger',
  'exact_out_route', 'shared_accounts_exact_out_route',
];
const discriminators = new Map(instructionNames.map(name => [
  createHash('sha256').update('global:' + name).digest('hex').slice(0, 16), name,
]));

function decodeInstruction(data: string): Buffer {
  let number = 0n;
  for (const character of data) {
    const digit = ALPHABET.indexOf(character);
    if (digit < 0) return Buffer.alloc(0);
    number = number * 58n + BigInt(digit);
  }
  const zeros = data.match(/^1*/)?.[0].length ?? 0;
  const hex = number === 0n ? '' : number.toString(16);
  return Buffer.concat([Buffer.alloc(zeros), Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex')]);
}

function swapInstruction(instruction: PartiallyDecodedInstruction): { poolAddress: string | null } | null {
  const program = instruction.programId.toBase58();
  if (![RAYDIUM, RAYDIUM_CLMM, ORCA, METEORA, JUPITER].includes(program)) return null;
  const data = decodeInstruction(instruction.data);
  if (program === RAYDIUM) {
    return data[0] === 9 || data[0] === 11 ? { poolAddress: instruction.accounts[1]?.toBase58() ?? null } : null;
  }
  const name = discriminators.get(data.subarray(0, 8).toString('hex'));
  if (!name) return null;
  if (program === RAYDIUM_CLMM && ['swap', 'swap_v2'].includes(name)) {
    return { poolAddress: instruction.accounts[2]?.toBase58() ?? null };
  }
  if (program === ORCA && ['swap', 'swap_v2'].includes(name)) {
    return { poolAddress: instruction.accounts[name === 'swap_v2' ? 4 : 2]?.toBase58() ?? null };
  }
  if (program === METEORA && name.startsWith('swap')) {
    return { poolAddress: instruction.accounts[0]?.toBase58() ?? null };
  }
  return program === JUPITER && name.includes('route') ? { poolAddress: null } : null;
}

function tokenDelta(before: TokenBalance[], after: TokenBalance[], address: string) {
  const totals = new Map<string, { raw: bigint; decimals: number }>();
  for (const [direction, balances] of [[-1n, before], [1n, after]] as const) {
    for (const balance of balances) {
      if (balance.owner !== address) continue;
      const amount = totals.get(balance.mint);
      totals.set(balance.mint, {
        raw: (amount?.raw ?? 0n) + direction * BigInt(balance.uiTokenAmount.amount),
        decimals: balance.uiTokenAmount.decimals,
      });
    }
  }
  return [...totals].map(([mint, value]) => ({
    mint,
    change: Number(value.raw) / 10 ** value.decimals,
  })).filter(value => Number.isFinite(value.change) && value.change !== 0);
}


type WalletInstruction = ParsedTransactionWithMeta['transaction']['message']['instructions'][number];

function temporaryWrappedSolDelta(instructions: WalletInstruction[], address: string): number {
  const spl = instructions.flatMap(instruction => {
    if (!('parsed' in instruction) || !SPL_TOKEN_PROGRAMS.some(program => program.equals(instruction.programId))) return [];
    return [instruction.parsed as { type: string; info: Record<string, unknown> }];
  });
  const walletAccounts = new Set(spl.flatMap(({ type, info }) => {
    return type.startsWith('initializeAccount') && info.mint === SOL_MINT && info.owner === address
      && typeof info.account === 'string' ? [info.account] : [];
  }));
  const temporary = new Set(spl.flatMap(({ type, info }) => {
    return type === 'closeAccount' && info.destination === address && typeof info.account === 'string'
      && walletAccounts.has(info.account) ? [info.account] : [];
  }));
  let total = 0n;
  for (const { type, info } of spl) {
    if (type !== 'transfer' && type !== 'transferChecked') continue;
    const amount = info.amount ?? (info.tokenAmount as { amount?: string } | undefined)?.amount;
    if (typeof amount !== 'string' || !/^\d+$/.test(amount)) continue;
    if (typeof info.source === 'string' && temporary.has(info.source)) total -= BigInt(amount);
    if (typeof info.destination === 'string' && temporary.has(info.destination)) total += BigInt(amount);
  }
  return Number(total) / LAMPORTS_PER_SOL;
}

function observeSwap(transaction: ParsedTransactionWithMeta, address: string): RpcSwap | null {
  const { meta, blockTime } = transaction;
  if (!meta || meta.err || !blockTime) return null;
  const { message, signatures } = transaction.transaction;
  if (!message.accountKeys.some(account => account.signer && account.pubkey.toBase58() === address)) return null;
  const instructions = [
    ...message.instructions,
    ...(meta.innerInstructions ?? []).flatMap(group => group.instructions),
  ];
  const decoded = instructions.flatMap(instruction => {
    if (!('data' in instruction)) return [];
    const swap = swapInstruction(instruction);
    return swap ? [swap] : [];
  });
  if (!decoded.length) return null;

  const deltas = tokenDelta(meta.preTokenBalances ?? [], meta.postTokenBalances ?? [], address);
  if (deltas.length === 1 && deltas[0].mint !== SOL_MINT) {
    const nativeDelta = temporaryWrappedSolDelta(instructions, address);
    if (nativeDelta !== 0 && Number.isFinite(nativeDelta)) deltas.push({ mint: SOL_MINT, change: nativeDelta });
  }
  if (deltas.length !== 2) return null;
  const input = deltas.find(value => value.change < 0);
  const output = deltas.find(value => value.change > 0);
  if (!input || !output) return null;

  const pools = [...new Set(decoded.flatMap(value => value.poolAddress ? [value.poolAddress] : []))];
  return {
    id: signatures[0],
    timestamp: blockTime,
    poolAddress: pools.length === 1 ? pools[0] : null,
    fromMint: input.mint,
    toMint: output.mint,
    fromAmount: -input.change,
    toAmount: output.change,
    feeSol: message.accountKeys[0]?.pubkey.toBase58() === address ? meta.fee / LAMPORTS_PER_SOL : null,
  };
}

export class SolanaClient {
  private readonly connection: Connection;
  private readonly endpoint: string;
  private readonly now: () => number;
  private readonly snapshotOnly: boolean;
  private lastHealth?: { expires: number; result: DataResult<{ status: 'ok' | 'unavailable'; slot: number | null }> };
  private wallets = new Map<string, { expires: number; result: Promise<DataResult<WalletSummary>> }>();

  constructor(options: SolanaClientOptions = {}) {
    const url = options.rpcUrl || 'https://api.mainnet-beta.solana.com';
    this.connection = new Connection(url, {
      commitment: 'confirmed',
      disableRetryOnRateLimit: true,
      fetch: (input, init) => {
        const timeout = AbortSignal.timeout(5000);
        return fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
      },
    });
    this.endpoint = new URL(url).origin;
    this.now = options.now ?? Date.now;
    this.snapshotOnly = options.snapshotOnly ?? false;
  }

  private async read<T>(method: string, read: () => Promise<T>) {
    const start = this.now();
    const stamp = (status: Provenance['status'], isLive: boolean): Provenance => ({
      endpoint: this.endpoint + '/#' + method,
      fetchedAt: new Date(this.now()).toISOString(),
      latencyMs: Math.max(0, this.now() - start),
      sourceMode: isLive ? 'LIVE_PUBLIC' : 'SNAPSHOT',
      status,
    });
    if (this.snapshotOnly) return { value: null, provenance: stamp('unsupported', false) };
    try {
      return { value: await read(), provenance: stamp('live', true) };
    } catch (error) {
      const rateLimited = (error instanceof SolanaJSONRPCError && error.code === 429)
        || (error instanceof Error && /429|too many requests/i.test(error.message));
      let status: Provenance['status'] = rateLimited ? 'rate_limited' : 'offline';
      if (error instanceof SolanaJSONRPCError && error.code === SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_UNSUPPORTED_TRANSACTION_VERSION) {
        status = 'unsupported';
      } else if ((method === 'getTransaction' || method === 'getTransaction (batch)')
        && error instanceof Error && error.name === 'StructError') {
        status = 'key' in error && error.key === 'version' ? 'unsupported' : 'invalid';
      }
      return { value: null, provenance: stamp(status, false), error };
    }
  }

  private async readTransactions(signatures: string[]) {
    if (!signatures.length) return [];
    const config = { maxSupportedTransactionVersion: 1, commitment: 'confirmed' } as const;
    const batch = await this.read('getTransaction (batch)', () => this.connection.getParsedTransactions(signatures, config));
    if (signatures.length === 1 || !['unsupported', 'invalid'].includes(batch.provenance.status)) return [batch];

    // The SDK discards readable siblings when one batch member fails validation.
    const recovered = [];
    for (const signature of signatures) {
      const item = await this.read('getTransaction', async () => [await this.connection.getParsedTransaction(signature, config)]);
      recovered.push(item);
      if (['offline', 'rate_limited'].includes(item.provenance.status) && !(item.error instanceof SolanaJSONRPCError)) break;
    }
    return recovered;
  }

  async getStatus(): Promise<DataResult<{ status: 'ok' | 'unavailable'; slot: number | null }>> {
    if (this.lastHealth && this.lastHealth.expires > this.now()) {
      const result = this.lastHealth.result;
      return {
        ...result,
        provenance: result.provenance.map(item => item.status === 'live' ? { ...item, status: 'cached' } : item),
      };
    }
    const { value, provenance } = await this.read('getSlot', () => this.connection.getSlot('confirmed'));
    const result: DataResult<{ status: 'ok' | 'unavailable'; slot: number | null }> = {
      sourceMode: provenance.sourceMode,
      provenance: [provenance],
      data: { status: value === null ? 'unavailable' : 'ok', slot: value },
    };
    this.lastHealth = { expires: this.now() + 20_000, result };
    return result;
  }

  async getWalletSummary(address: string): Promise<DataResult<WalletSummary>> {
    const owner = new PublicKey(address);
    const cached = this.wallets.get(address);
    if (cached && cached.expires > this.now()) {
      const result = await cached.result;
      return {
        ...result,
        provenance: result.provenance.map(item => item.status === 'live' ? { ...item, status: 'cached' } : item),
      };
    }
    const result = this.loadWallet(owner, address);
    if (this.wallets.size >= 64) {
      const oldestAddress = this.wallets.keys().next().value;
      if (oldestAddress) this.wallets.delete(oldestAddress);
    }
    this.wallets.set(address, { expires: this.now() + 25_000, result });
    return result;
  }

  private async loadWallet(owner: PublicKey, address: string): Promise<DataResult<WalletSummary>> {
    const [balance, recent, ...tokenAccounts] = await Promise.all([
      this.read('getBalance', () => this.connection.getBalance(owner)),
      this.read('getSignaturesForAddress', () => this.connection.getSignaturesForAddress(owner, { limit: 16 }, 'confirmed')),
      ...SPL_TOKEN_PROGRAMS.map(programId => this.read(
        'getTokenAccountsByOwner',
        () => this.connection.getParsedTokenAccountsByOwner(owner, { programId }),
      )),
    ] as const);
    const signatureList = recent.value ?? [];
    const successfulSignatures = signatureList.filter(signature => !signature.err).slice(0, 8).map(value => value.signature);
    const transactions = await this.readTransactions(successfulSignatures);
    const tokenSummary = new Map<string, WalletSummary['tokenAccounts'][number]>();
    for (const batch of tokenAccounts) {
      for (const { account } of batch.value?.value ?? []) {
        const { mint, tokenAmount } = account.data.parsed.info as {
          mint: string; tokenAmount: { uiAmountString: string; decimals: number };
        };
        const current = tokenSummary.get(mint);
        tokenSummary.set(mint, {
          mint,
          amount: Number(tokenAmount.uiAmountString) + (current?.amount ?? 0),
          decimals: tokenAmount.decimals,
          accountCount: 1 + (current?.accountCount ?? 0),
        });
      }
    }

    const provenance = [balance.provenance, recent.provenance, ...tokenAccounts.map(item => item.provenance)];
    const swaps: RpcSwap[] = [];
    let available = 0;
    for (const read of transactions) {
      let source = read.provenance;
      for (const transaction of read.value ?? []) {
        if (!transaction) continue;
        try {
          const swap = observeSwap(transaction, address);
          if (swap) swaps.push(swap);
          available++;
        } catch {
          source = { ...source, sourceMode: 'SNAPSHOT', status: 'invalid' };
        }
      }
      provenance.push(source);
    }
    const notes = provenance.some(item => item.sourceMode === 'SNAPSHOT')
      ? ['Solana RPC coverage is partial or unavailable. Missing balances are reported as unavailable.']
      : [];
    const missing = successfulSignatures.length - available;
    if (missing) {
      const unsupported = transactions.filter(item => item.provenance.status === 'unsupported').length;
      notes.push(`Transaction details unavailable for ${missing} of ${successfulSignatures.length} recent successful signatures.`
        + (unsupported ? ` ${unsupported} had an unsupported transaction version. Supported versions are legacy, v0 and v1.` : ''));
    }
    return {
      sourceMode: provenance.every(item => item.sourceMode === 'LIVE_PUBLIC') ? 'LIVE_PUBLIC' : 'SNAPSHOT',
      provenance,
      notes: notes.length ? notes : undefined,
      data: {
        address,
        solBalance: balance.value === null ? null : balance.value / LAMPORTS_PER_SOL,
        tokenAccounts: [...tokenSummary.values()].sort((a, b) => a.mint.localeCompare(b.mint)),
        signatures: signatureList.map(item => ({
          signature: item.signature,
          slot: item.slot,
          blockTime: item.blockTime ?? null,
          failed: item.err !== null,
        })),
        swaps,
      },
    };
  }
}

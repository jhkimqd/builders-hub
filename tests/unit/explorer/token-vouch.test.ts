import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { canVouch, isVouched, MIN_POOL_AGE_MS, quoteSideUsd, safeSymbol, type DexPair } from '@/lib/token-vouch';
import type { TokenMap } from '@/lib/token-list';

const NOW = Date.UTC(2026, 11, 30);
const TOKEN = '0x' + 'a1'.repeat(20);
const OTHER = '0x' + 'b2'.repeat(20);
const USDC = '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E';
const WAVAX = '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7';

const pair = (over: Partial<DexPair> = {}): DexPair => ({
  baseToken: { address: TOKEN },
  quoteToken: { address: USDC },
  priceNative: '0.16',
  priceUsd: '0.16',
  liquidity: { quote: 17_000 },
  pairCreatedAt: NOW - 15 * 86_400_000,
  ...over,
});

describe('isVouched', () => {
  it('vouches for a token with a week-old pool that holds enough USDC', () => {
    expect(isVouched('43114', TOKEN, [pair()], NOW)).toBe(true);
  });

  it('does not vouch with no pool, a new pool or a pool of unknown age', () => {
    expect(isVouched('43114', TOKEN, [], NOW)).toBe(false);
    expect(isVouched('43114', TOKEN, [pair({ pairCreatedAt: NOW - MIN_POOL_AGE_MS + 1 })], NOW)).toBe(false);
    expect(isVouched('43114', TOKEN, [pair({ pairCreatedAt: undefined })], NOW)).toBe(false);
  });

  it('counts only the side the deployer cannot mint', () => {
    // a self-priced token side makes any headline liquidity
    const inflated = pair({ liquidity: { quote: 5, usd: 90_000_000, base: 1e15 } as DexPair['liquidity'] });
    expect(isVouched('43114', TOKEN, [inflated], NOW)).toBe(false);
    // a copy of USDC at another address is not USDC
    expect(isVouched('43114', TOKEN, [pair({ quoteToken: { address: OTHER } })], NOW)).toBe(false);
  });

  it('values a quote that is not a dollar, and adds pools together', () => {
    const avax = pair({ quoteToken: { address: WAVAX }, priceNative: '0.01', priceUsd: '0.06', liquidity: { quote: 1_000 } });
    expect(quoteSideUsd('43114', TOKEN, avax)).toBeCloseTo(6_000);
    expect(isVouched('43114', TOKEN, [avax], NOW)).toBe(false);
    expect(isVouched('43114', TOKEN, [avax, avax], NOW)).toBe(true);
  });

  it('gives a pool to its own token only, and none on a chain with no majors', () => {
    expect(isVouched('43114', OTHER, [pair()], NOW)).toBe(false);
    expect(isVouched('4337', TOKEN, [pair()], NOW)).toBe(false);
    expect(quoteSideUsd('43114', TOKEN, pair({ priceNative: '0' }))).toBe(0);
  });
});

describe('safeSymbol', () => {
  const info = (symbol: string) => ({ symbol, name: symbol, decimals: 18, logoURI: null });
  const listed: TokenMap = new Map([['0x1', info('USDC')], ['0x2', info('USDT.E')]]);

  it('keeps a plain name', () => {
    for (const s of ['ABC', 'wXYZ', 'fooUSD', 'EXAMPLE']) expect(safeSymbol(s, listed, 'AVAX'), s).toBe(s);
  });

  it('refuses a copy of a listed token or the native coin, dressed up or not', () => {
    for (const s of ['USDC', '$USDC', 'USDC.', 'USDC_', 'USDT.e', 'AVAX', '$AVAX', '\u0410VAX', 'U\u200bSDC']) expect(safeSymbol(s, listed, 'AVAX'), s).toBeNull();
  });

  it('refuses an advert', () => {
    for (const s of ['EXAMPLE.NET', 'example.com_x', 'CLAIM', 'free-airdrop', 'www-example', '$$$', '']) expect(safeSymbol(s, listed, 'AVAX'), s).toBeNull();
  });
});

describe('/api/token-vouch', () => {
  const fetchMock = vi.fn();
  const ask = async (addresses: string[], chainId = '43114') => {
    const { GET } = await import('@/app/api/token-vouch/[chainId]/route');
    return GET(new NextRequest(`https://example.com/api/token-vouch/${chainId}?addresses=${addresses.join(',')}`), { params: Promise.resolve({ chainId }) });
  };
  /* as DexScreener answers: tokens/v1 gives one pair a token, token-pairs/v1 all of one token's */
  const feed = (pools: Record<string, DexPair[]>) => async (url: string) => {
    const [kind, , , tokens] = new URL(url).pathname.split('/').slice(1);
    const of = tokens.split(',').map((t) => pools[t] ?? []);
    return Response.json(kind === 'tokens' ? of.flatMap((p) => p.slice(0, 1)) : of.flat());
  };
  beforeEach(() => {
    vi.resetModules();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('answers with the vouched tokens and holds the answer', async () => {
    fetchMock.mockImplementation(feed({ [TOKEN]: [pair()] }));
    expect(await (await ask([TOKEN, OTHER])).json()).toEqual({ vouched: [TOKEN] });
    // one read for both, one for the pools of the token that has any
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await (await ask([OTHER, TOKEN])).json()).toEqual({ vouched: [TOKEN] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reads every pool, not only the one the first read gives', async () => {
    fetchMock.mockImplementation(feed({ [TOKEN]: [pair({ quoteToken: { address: OTHER } }), pair()] }));
    expect(await (await ask([TOKEN])).json()).toEqual({ vouched: [TOKEN] });
  });

  it('vouches for nothing while the feed is down, and asks again after', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('', { status: 429 }));
    const down = await ask([TOKEN]);
    expect(await down.json()).toEqual({ vouched: [] });
    expect(down.headers.get('cache-control')).toBe('no-store');
    fetchMock.mockImplementation(feed({ [TOKEN]: [pair()] }));
    expect(await (await ask([TOKEN])).json()).toEqual({ vouched: [TOKEN] });
  });

  it('stops a client that keeps asking about new tokens', async () => {
    fetchMock.mockImplementation(feed({}));
    const some = (from: number) => Array.from({ length: 60 }, (_, i) => `0x${(from + i).toString(16).padStart(40, '0')}`);
    expect((await ask(some(1))).status).toBe(200);
    expect((await ask(some(100))).status).toBe(200);
    expect((await ask(some(200))).status).toBe(429);
    // what is held costs the feed nothing
    expect((await ask(some(1))).status).toBe(200);
  });

  it('asks nothing for a bad address or another chain', async () => {
    await ask(['../x']);
    await ask([TOKEN], '4337');
    await ask([TOKEN], 'constructor');
    expect(canVouch('constructor')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { decodeFunctionData, encodeFunctionResult, multicall3Abi, type Hex } from 'viem';

/* Made-up list, addresses and node. The node's URL stands for one with a token in it. */
const NODE = 'https://node.example.com/secret-token';
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
const HOLDER = addr(0xabc);
const COUNT = 700;
const CALLS = 3;
const list = Array.from({ length: COUNT }, (_, i) => ({ chainId: 43114, address: addr(i + 1), symbol: `T${i + 1}`, name: `Token ${i + 1}`, decimals: 18 }));

const fetchMock = vi.fn();
const rpcCalls = () => fetchMock.mock.calls.filter(([url]) => !String(url).includes('tokens.coingecko.com'));

/** a chain where the holder has 7 of token 3 and 9 of the last token; token 2 reverts */
const node = (init: RequestInit) => {
  const { args } = decodeFunctionData({ abi: multicall3Abi, data: JSON.parse(init.body as string).params[0].data as Hex });
  const amounts: Record<string, bigint> = { [addr(3)]: 7n, [addr(COUNT)]: 9n };
  const result = (args![0] as { target: Hex }[]).map((c) => {
    if (c.target.toLowerCase() === addr(2)) return { success: false, returnData: '0x' as Hex };
    const v = amounts[c.target.toLowerCase()] ?? 0n;
    return { success: true, returnData: `0x${v.toString(16).padStart(64, '0')}` as Hex };
  });
  return Response.json({ jsonrpc: '2.0', id: 1, result: encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result }) });
};

const ask = async (address = HOLDER, chainId = '43114') => {
  const { GET } = await import('@/app/api/address-balances/[chainId]/[address]/route');
  return GET(new NextRequest(`https://example.com/api/address-balances/${chainId}/${address}`), { params: Promise.resolve({ chainId, address }) });
};

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('CCHAIN_DEBUG_RPC_URL', NODE);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init: RequestInit) => (String(url).includes('tokens.coingecko.com') ? Response.json({ tokens: list }) : node(init)));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('/api/address-balances', () => {
  it('reads the whole list in a few RPC calls, and answers with what is held', async () => {
    const res = await ask();
    const body = await res.json();
    expect(body.holdings.map((h: { address: string; amount: string; token: { symbol: string } }) => [h.address, h.amount, h.token.symbol])).toEqual([
      [addr(3), '7', 'T3'],
      [addr(COUNT), '9', `T${COUNT}`],
    ]);
    expect(rpcCalls()).toHaveLength(CALLS);
    for (const [url] of rpcCalls()) expect(url).toBe(NODE);
  });

  it('asks the public RPC when the node fails', async () => {
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (String(url).includes('tokens.coingecko.com')) return Response.json({ tokens: list });
      return url === NODE ? new Response('', { status: 503 }) : node(init);
    });
    expect((await (await ask()).json()).holdings).toHaveLength(2);
    expect(rpcCalls()).toHaveLength(2 * CALLS);
  });

  it('answers 502 with no upstream detail when nothing answers', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes('tokens.coingecko.com')) return Response.json({ tokens: list });
      throw new Error(`cannot reach ${url}`);
    });
    const res = await ask();
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain('secret-token');
  });

  it('fails whole when one part fails, rather than call those tokens not held', async () => {
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (String(url).includes('tokens.coingecko.com')) return Response.json({ tokens: list });
      return JSON.parse(init.body as string).params[0].data.includes(addr(COUNT).slice(2)) ? new Response('', { status: 503 }) : node(init);
    });
    expect((await ask()).status).toBe(502);
  });

  it('holds an answer a minute, and shares one read between requests that arrive together', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const mixedCase = HOLDER.replace('abc', 'AbC');
      const both = await Promise.all([ask(), ask(mixedCase)]);
      for (const res of both) expect(res.headers.get('cache-control')).toContain('s-maxage=60');
      await ask();
      expect(rpcCalls()).toHaveLength(CALLS);
      vi.setSystemTime(Date.now() + 61_000);
      await ask();
      expect(rpcCalls()).toHaveLength(2 * CALLS);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not hold a failure', async () => {
    const working = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => (String(url).includes('tokens.coingecko.com') ? Response.json({ tokens: list }) : new Response('', { status: 503 })));
    const failed = await ask();
    expect(failed.status).toBe(502);
    expect(failed.headers.get('cache-control')).toBeNull();
    fetchMock.mockImplementation(working);
    expect((await ask()).status).toBe(200);
  });

  it('asks nothing upstream for a bad address or a chain with no list', async () => {
    expect((await ask('0x12')).status).toBe(400);
    expect((await ask(HOLDER, '4337')).status).toBe(404);
    expect((await ask(HOLDER, 'constructor')).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops a client that keeps asking', async () => {
    for (let i = 0; i < 30; i++) expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(429);
    expect(rpcCalls()).toHaveLength(CALLS);
  });
});

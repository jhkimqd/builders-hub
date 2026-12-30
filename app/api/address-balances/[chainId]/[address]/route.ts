import { NextRequest, NextResponse } from 'next/server';
import { decodeFunctionResult, encodeFunctionData, erc20Abi, multicall3Abi, type Hex } from 'viem';
import { trimCache } from '@/lib/api/cache-bounds';
import { MULTICALL3 } from '@/lib/explorer-rpc';
import { clientBucket } from '@/lib/net/clientIp';
import type { TokenInfo } from '@/lib/token-list';
import { readTokenList } from '@/lib/token-list.server';

// An address's balance of every token on the chain's Token List, read when a
// reader opens the Holdings tab. The whole list is seconds of work for the
// node, so no page asks for it on load, it goes out as a few eth_calls (one
// alone could run into the node's time limit), and an answer is held a minute:
// by the CDN, and here for the requests that reach this instance together.

export const dynamic = 'force-dynamic';

const NODES: Record<string, { url: string | undefined; fallback: string }> = {
  '43114': { url: process.env.CCHAIN_DEBUG_RPC_URL, fallback: 'https://api.avax.network/ext/bc/C/rpc' },
};
const TIMEOUT_MS = 8_000;
const TOKENS_PER_CALL = 250;
const TTL_MS = 60_000;
const MAX_CACHED = 500;

// per client per instance: opening the tab asks once
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 30;
const MAX_CLIENTS = 5_000;
const seen = new Map<string, { n: number; t: number }>();

function allow(client: string): boolean {
  const now = Date.now();
  const e = seen.get(client);
  if (e && now - e.t <= WINDOW_MS) return ++e.n <= MAX_PER_WINDOW;
  seen.delete(client);
  seen.set(client, { n: 1, t: now });
  trimCache(seen, MAX_CLIENTS);
  return true;
}

async function ethCall(url: string, data: Hex): Promise<Hex> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'builders-hub-explorer' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: MULTICALL3, data }, 'latest'] }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: 'no-store',
  });
  const result = res.ok ? ((await res.json()) as { result?: Hex }).result : undefined;
  if (!result || result === '0x') throw new Error(`HTTP ${res.status}`);
  return result;
}

/** the nonzero balances among these tokens; a token that does not answer is left out */
async function heldOf(node: (typeof NODES)[string], tokens: [string, TokenInfo][], balanceOf: Hex) {
  const data = encodeFunctionData({
    abi: multicall3Abi,
    functionName: 'aggregate3',
    args: [tokens.map(([a]) => ({ target: a as Hex, allowFailure: true, callData: balanceOf }))],
  });
  // a node outage must not take the tab down with it
  const raw = node.url ? await ethCall(node.url, data).catch(() => ethCall(node.fallback, data)) : await ethCall(node.fallback, data);
  const out = decodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', data: raw });
  return tokens.flatMap(([address, token], i) => {
    const { success, returnData } = out[i];
    const amount = success && returnData.length >= 66 ? BigInt(returnData.slice(0, 66)) : 0n;
    return amount > 0n ? [{ address, amount: amount.toString(), token }] : [];
  });
}

async function readHoldings(chainId: string, address: string) {
  const tokens = Object.entries((await readTokenList(chainId)) ?? {});
  const balanceOf = encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [address as Hex] });
  const chunks: (typeof tokens)[] = [];
  for (let i = 0; i < tokens.length; i += TOKENS_PER_CALL) chunks.push(tokens.slice(i, i + TOKENS_PER_CALL));
  // one missing part would read as "not held": all of them, or a failure
  return (await Promise.all(chunks.map((c) => heldOf(NODES[chainId], c, balanceOf)))).flat();
}

// the read itself, not its answer, so requests that arrive together share it
const cache = new Map<string, { at: number; read: ReturnType<typeof readHoldings> }>();

function holdingsOf(chainId: string, address: string) {
  const key = `${chainId}:${address}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.read;
  const read = readHoldings(chainId, address);
  cache.delete(key);
  cache.set(key, { at: Date.now(), read });
  trimCache(cache, MAX_CACHED);
  // a failure is not an answer: the next request tries again
  read.catch(() => cache.get(key)?.read === read && cache.delete(key));
  return read;
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ chainId: string; address: string }> }) {
  const { chainId, address } = await params;
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return NextResponse.json({ error: 'bad address' }, { status: 400 });
  if (!Object.hasOwn(NODES, chainId)) return NextResponse.json({ error: 'no token list for this chain' }, { status: 404 });
  if (!allow(clientBucket(req))) return NextResponse.json({ error: 'rate limit' }, { status: 429, headers: { 'retry-after': '60' } });

  try {
    const holdings = await holdingsOf(chainId, address.toLowerCase());
    return NextResponse.json({ holdings }, { headers: { 'Cache-Control': 'public, max-age=0, s-maxage=60' } });
  } catch {
    // never echo an upstream error: the node's URL carries a token
    return NextResponse.json({ error: 'balances unavailable' }, { status: 502 });
  }
}

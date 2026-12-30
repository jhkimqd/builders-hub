import { NextRequest, NextResponse } from 'next/server';
import { trimCache } from '@/lib/api/cache-bounds';
import { clientBucket } from '@/lib/net/clientIp';
import { canVouch, isVouched, type DexPair } from '@/lib/token-vouch';

// Which of these unlisted tokens a real market vouches for (lib/token-vouch.ts),
// read off DexScreener's pools (no key, 300 requests a minute). tokens/v1 takes
// 30 tokens but gives one pair each, so it only says which have a market at all
// (few do); token-pairs/v1 then gives every pool of those. Each token's answer
// is held an hour. A failed read vouches for nothing and is not held, so an
// outage hides a token behind a click and never lets spam through.

const DEX_CHAIN: Record<string, string> = { '43114': 'avalanche' };
const TTL_MS = 3_600_000;
const MAX_ADDRESSES = 60;
const PER_REQUEST = 30;
const MAX_CACHED = 5_000;

const cache = new Map<string, { at: number; ok: boolean }>();

// new tokens a client may ask about, per instance: the feed's budget is shared by every reader
const WINDOW_MS = 60_000;
const MAX_NEW_PER_WINDOW = 120;
const MAX_CLIENTS = 5_000;
const asked = new Map<string, { n: number; t: number }>();

function allow(client: string, n: number, now: number): boolean {
  const e = asked.get(client);
  if (!e || now - e.t > WINDOW_MS) {
    asked.delete(client);
    asked.set(client, { n, t: now });
    trimCache(asked, MAX_CLIENTS);
    return n <= MAX_NEW_PER_WINDOW;
  }
  e.n += n;
  return e.n <= MAX_NEW_PER_WINDOW;
}

async function readPairs(path: string): Promise<DexPair[]> {
  const res = await fetch(`https://api.dexscreener.com/${path}`, {
    headers: { 'user-agent': 'builders-hub-explorer/1.0' },
    signal: AbortSignal.timeout(6_000),
    cache: 'no-store',
  });
  const pairs = res.ok ? await res.json() : null;
  if (!Array.isArray(pairs)) throw new Error(`HTTP ${res.status}`);
  return pairs as DexPair[];
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ chainId: string }> }) {
  const { chainId } = await params;
  const raw = req.nextUrl.searchParams.get('addresses') ?? '';
  const addresses = [...new Set(raw.toLowerCase().split(','))].filter((a) => /^0x[0-9a-f]{40}$/.test(a)).slice(0, MAX_ADDRESSES);
  if (!Object.hasOwn(DEX_CHAIN, chainId) || !canVouch(chainId) || !addresses.length) {
    return NextResponse.json({ vouched: [] }, { headers: { 'Cache-Control': 'public, max-age=3600' } });
  }

  const dex = DEX_CHAIN[chainId];
  const now = Date.now();
  const known = (a: string) => {
    const hit = cache.get(`${chainId}:${a}`);
    return hit && now - hit.at < TTL_MS ? hit : undefined;
  };
  const todo = addresses.filter((a) => !known(a));
  if (todo.length && !allow(clientBucket(req), todo.length, now)) {
    return NextResponse.json({ error: 'rate limit' }, { status: 429, headers: { 'retry-after': '60' } });
  }
  const answers = new Map(addresses.map((a) => [a, known(a)?.ok ?? false]));
  const settle = (a: string, ok: boolean) => {
    answers.set(a, ok);
    cache.set(`${chainId}:${a}`, { at: now, ok });
  };
  let failed = false;
  const chunks: string[][] = [];
  for (let i = 0; i < todo.length; i += PER_REQUEST) chunks.push(todo.slice(i, i + PER_REQUEST));
  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const traded = new Set((await readPairs(`tokens/v1/${dex}/${chunk.join(',')}`)).map((p) => p.baseToken?.address?.toLowerCase()));
        await Promise.all(
          chunk.map(async (a) => {
            if (!traded.has(a)) return settle(a, false);
            try {
              settle(a, isVouched(chainId, a, await readPairs(`token-pairs/v1/${dex}/${a}`), now));
            } catch {
              failed = true;
            }
          }),
        );
      } catch {
        failed = true;
      }
    }),
  );
  trimCache(cache, MAX_CACHED);
  return NextResponse.json(
    { vouched: addresses.filter((a) => answers.get(a)) },
    { headers: { 'Cache-Control': failed ? 'no-store' : 'public, max-age=600, s-maxage=3600' } },
  );
}

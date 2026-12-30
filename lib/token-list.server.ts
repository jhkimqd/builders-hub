import 'server-only';
import type { TokenInfo } from '@/lib/token-list';

/* The chain's Token List (the tokenlists.org schema), read on the server and
   held a day. /api/token-list serves it to the page, and
   /api/address-balances reads an address's balance of every token on it. */

const TOKEN_LISTS: Record<string, string> = {
  '43114': 'https://tokens.coingecko.com/avalanche/all.json',
};

interface ListToken extends Omit<TokenInfo, 'logoURI'> {
  chainId: number;
  address: string;
  logoURI?: string;
}

/** the list keyed by lowercase address; null for a chain with none. Throws when it cannot be read */
export async function readTokenList(chainId: string): Promise<Record<string, TokenInfo> | null> {
  if (!Object.hasOwn(TOKEN_LISTS, chainId)) return null;
  const res = await fetch(TOKEN_LISTS[chainId], {
    headers: { 'user-agent': 'builders-hub-explorer/1.0' },
    next: { revalidate: 86_400 },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const list = (await res.json()) as { tokens?: ListToken[] };
  const tokens: Record<string, TokenInfo> = {};
  for (const t of list.tokens ?? []) {
    if (String(t.chainId) !== chainId || !t.address) continue;
    tokens[t.address.toLowerCase()] = { symbol: t.symbol, name: t.name, decimals: t.decimals, logoURI: t.logoURI ?? null };
  }
  return tokens;
}

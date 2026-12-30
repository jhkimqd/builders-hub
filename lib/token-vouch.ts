/* Which unlisted tokens may show in an address's holdings with no click.
   Anyone can send a token, name it USDC, spread it over thousands of wallets
   and emit any Transfer event, so a symbol, a holder count or a transfer
   count proves nothing. A token is vouched for when DEX pools a week old or
   older hold enough of a major asset against it. Only the major's side
   counts: the token's own side is worth whatever its deployer says it is.
   This is a bar, not a proof: the money can be taken out again, and the age is
   the pool's, not the money's. So a vouched token still shows as unlisted, with
   no price and in no total. The rest stays one click away. */

import { declaredSymbol, type TokenMap } from '@/lib/token-list';

export const MIN_QUOTE_USD = 10_000;
export const MIN_POOL_AGE_MS = 7 * 86_400_000;

/** the assets a pool's other side may hold, by address: a symbol can be copied */
const MAJOR_QUOTES: Record<string, ReadonlySet<string>> = {
  '43114': new Set([
    '0x0000000000000000000000000000000000000000', // AVAX, in a Uniswap v4 pool
    '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7', // WAVAX
    '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e', // USDC
    '0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7', // USDt
    '0x152b9d0fdc40c096757f570a51e494bd4b943e50', // BTC.b
    '0x49d5c2bdffac6ce2bfdb6640f4f80f226bc10bab', // WETH.e
  ]),
};

/** the fields read off a DexScreener pair */
export interface DexPair {
  baseToken?: { address?: string };
  quoteToken?: { address?: string };
  /** the base token's price in the quote token, and in USD */
  priceNative?: string;
  priceUsd?: string;
  liquidity?: { quote?: number };
  pairCreatedAt?: number;
}

export const canVouch = (chainId: string): boolean => Object.hasOwn(MAJOR_QUOTES, chainId);

/** USD of the major asset a pool holds against the token; 0 for a pool against anything else */
export function quoteSideUsd(chainId: string, token: string, p: DexPair): number {
  if (p.baseToken?.address?.toLowerCase() !== token.toLowerCase()) return 0;
  if (!canVouch(chainId) || !MAJOR_QUOTES[chainId].has(p.quoteToken?.address?.toLowerCase() ?? '')) return 0;
  const usd = (p.liquidity?.quote ?? 0) * (Number(p.priceUsd) / Number(p.priceNative));
  return Number.isFinite(usd) && usd > 0 ? usd : 0;
}

/** whether pools old enough hold enough of the majors against the token */
export function isVouched(chainId: string, token: string, pairs: DexPair[], now: number): boolean {
  const usd = pairs
    .filter((p) => typeof p.pairCreatedAt === 'number' && now - p.pairCreatedAt >= MIN_POOL_AGE_MS)
    .reduce((sum, p) => sum + quoteSideUsd(chainId, token, p), 0);
  return usd >= MIN_QUOTE_USD;
}

/** a web address or a call to act, in a symbol: an advert, not a name. "USDC.e" is neither */
const ADVERT = /\.[a-z]{2,}|https?|www|claim|airdrop|reward|visit/i;

/** the symbol an unlisted token may be shown by, or null. On top of declaredSymbol, "$USDC" and "USDC_" are
 *  copies of USDC, and an advert is no name */
export function safeSymbol(symbol: string | undefined, listed: TokenMap, native: string): string | null {
  const said = declaredSymbol(symbol, listed, native);
  if (!said || ADVERT.test(said)) return null;
  const bare = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const own = bare(said);
  if (!own || own === bare(native) || [...listed.values()].some((t) => bare(t.symbol) === own)) return null;
  return said;
}

"use client";

import { useEffect, useMemo, useState } from "react";
import type { TokenListState } from "@/lib/token-list";
import { canVouch, safeSymbol } from "@/lib/token-vouch";
import type { Transfer } from "@/lib/evm-explorer";
import { useAddressBalances, useUnlistedTokenMeta } from "./useErc20";

/* The tokens an address holds that the Token List does not carry. Most are
   airdropped spam, so they never join the listed holdings or any total: the
   ones a market vouches for (lib/token-vouch.ts) show with a mark, the rest
   wait behind a click. Each is read in a call of its own, so a contract that
   burns all the gas it is given blanks no balance but its own. Until the list
   is read, no token can be called unlisted. */

export interface UnlistedHolding {
  address: string;
  amount: bigint;
  /** null when the token does not say, or says something it should not be called by */
  symbol: string | null;
  decimals: number | null;
}

function useVouched(chainId: string, addrs: string[]): Set<string> {
  const key = (canVouch(chainId) ? [...addrs] : []).sort().slice(0, 60).join(",");
  const [state, setState] = useState<{ key: string; set: Set<string> }>({ key: "", set: new Set() });
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    fetch(`/api/token-vouch/${chainId}?addresses=${key}`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : { vouched: [] }))
      .then((body: { vouched?: string[] }) => setState({ key, set: new Set(body.vouched ?? []) }))
      .catch(() => {});
    return () => controller.abort();
  }, [chainId, key]);
  return state.set;
}

export function useUnlistedHoldings(
  rpcUrl: string | undefined,
  chainId: string,
  address: string,
  transfers: Transfer[] | undefined,
  { tokens, state }: TokenListState,
  native: string,
): { vouched: UnlistedHolding[]; rest: UnlistedHolding[] } {
  const touched = useMemo(
    () => [...new Set((state === "ready" ? (transfers ?? []) : []).filter((x) => /^erc-?20$/i.test(x.standard)).map((x) => x.token.toLowerCase()))].filter((a) => !tokens.has(a)),
    [transfers, tokens, state],
  );
  // no unlisted token touched: nothing to read
  const { balances } = useAddressBalances(touched.length ? rpcUrl : undefined, address, touched, true);
  const heldAddrs = useMemo(() => [...balances.keys()], [balances]);
  const meta = useUnlistedTokenMeta(rpcUrl, heldAddrs, true);
  const ok = useVouched(chainId, heldAddrs);
  return useMemo(() => {
    const vouched: UnlistedHolding[] = [];
    const rest: UnlistedHolding[] = [];
    for (const [a, amount] of balances) {
      const m = meta.get(a);
      const symbol = safeSymbol(m?.symbol, tokens, native);
      // a market does not excuse a copied name
      (ok.has(a) && symbol ? vouched : rest).push({ address: a, amount, symbol, decimals: m?.decimals ?? null });
    }
    return { vouched, rest };
  }, [balances, meta, ok, tokens, native]);
}

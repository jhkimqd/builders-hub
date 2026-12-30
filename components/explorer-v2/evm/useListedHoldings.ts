"use client";

import { useEffect, useState } from "react";
import type { TokenInfo } from "@/lib/token-list";

/* An address's balance of every token on the Token List
   (/api/address-balances). That is real work for the node, so it is read once,
   when `open` says the reader is looking at the holdings. Only the C-Chain has
   a list. */

const LISTED_CHAIN = "43114";

export interface ListedHolding {
  address: string;
  amount: bigint;
  token: TokenInfo;
}

/** `held` is null until the read is in, and stays null when it fails */
export function useListedHoldings(chainId: string, address: string, open: boolean): { held: ListedHolding[] | null; loading: boolean } {
  const scope = chainId === LISTED_CHAIN ? `${chainId}/${address.toLowerCase()}` : "";
  const [read, setRead] = useState<{ scope: string; held: ListedHolding[] | null }>({ scope: "", held: null });
  const done = scope === "" || read.scope === scope;
  useEffect(() => {
    if (done || !open) return;
    const controller = new AbortController();
    fetch(`/api/address-balances/${scope}`, { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((body: { holdings: { address: string; amount: string; token: TokenInfo }[] }) =>
        setRead({ scope, held: body.holdings.map((h) => ({ ...h, amount: BigInt(h.amount) })) }),
      )
      .catch(() => {
        if (!controller.signal.aborted) setRead({ scope, held: null });
      });
    return () => controller.abort();
  }, [scope, open, done]);
  return { held: scope !== "" && done ? read.held : null, loading: open && !done };
}

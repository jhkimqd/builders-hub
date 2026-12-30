"use client";

import { useState } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { Board, HEAD } from "@/components/explorer-v2/ui";
import { truncate } from "@/components/explorer-v2/format";
import { formatPriceUsd, formatTokenAmount, formatUsd, usdOfToken, type TokenInfo } from "@/lib/token-list";
import { EmptyRow } from "./AddressTables";
import { formatEther } from "./format";
import { NativeMark, TokenLogo, TokenMark } from "./TokenMark";
import type { UnlistedHolding } from "./useUnlistedHoldings";

/* What an address holds: the native coin, the tokens on the Token List,
   then the unlisted ones (useUnlistedHoldings). An unlisted token never has
   a price or a value here, whatever a feed says about it. */

export function HoldingsTable({
  base,
  chainId,
  sym,
  nativeWei,
  usd,
  holdings,
  prices,
  ready,
  incomplete,
  hasList,
  unlisted,
}: {
  base: string;
  chainId: string;
  sym: string;
  nativeWei: bigint | null;
  usd: number | null;
  holdings: { address: string; amount: bigint; token: TokenInfo }[];
  prices: Map<string, number>;
  ready: boolean;
  /** the token list or some balances could not be read */
  incomplete: boolean;
  /** the chain has a token list: most L1s and Fuji do not */
  hasList: boolean;
  unlisted: { vouched: UnlistedHolding[]; rest: UnlistedHolding[] };
}) {
  const [open, setOpen] = useState(false);
  const n = unlisted.rest.length;
  return (
    <Board>
      <div className={cn(HEAD, "grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_8rem_10rem]")}>
        <span>Asset</span>
        <span className="text-right">Balance</span>
        <span className="text-right">Price</span>
        <span className="text-right">Value</span>
      </div>
      {/* the native coin leads the ledger */}
      <HoldingRow
        mark={<span className="flex items-center gap-2"><NativeMark symbol={sym} size={16} /><span className="text-zinc-400 dark:text-zinc-500">Avalanche</span></span>}
        balance={nativeWei === null ? "…" : formatEther(nativeWei.toString(), { decimals: 4 })}
        symbol={sym}
        price={formatPriceUsd(usd ?? undefined)}
        value={nativeWei !== null && usd ? formatUsd((Number(nativeWei) / 1e18) * usd) : "—"}
      />
      {holdings.map((h) => (
        <HoldingRow
          key={h.address}
          href={`${base}/address/${h.address}`}
          mark={
            <span className="flex items-center gap-2">
              <TokenMark address={h.address} chainId={chainId} token={h.token} size={16} />
              <span className="truncate text-zinc-400 dark:text-zinc-500">{h.token.name}</span>
            </span>
          }
          balance={formatTokenAmount(h.amount, h.token.decimals)}
          symbol={h.token.symbol}
          price={formatPriceUsd(prices.get(h.address))}
          value={usdOfToken(h.amount, h.token.decimals, prices.get(h.address)) ?? "—"}
        />
      ))}
      {unlisted.vouched.map((h) => <UnlistedRow key={h.address} base={base} chainId={chainId} h={h} />)}
      {ready && !incomplete && hasList && holdings.length === 0 && unlisted.vouched.length === 0 && <EmptyRow>no listed tokens held</EmptyRow>}
      {ready && !hasList && !incomplete && n === 0 && <EmptyRow>no tokens found in its recent transfers</EmptyRow>}
      {incomplete && <EmptyRow>Some token balances could not be read. Reload the page to try again.</EmptyRow>}
      {!ready && !incomplete && <EmptyRow>Loading…</EmptyRow>}
      {n > 0 && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="w-full px-5 py-3 text-left font-mono text-[11px] text-zinc-500 transition-colors hover:bg-zinc-50 hover:text-zinc-900 md:px-6 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
        >
          {open ? "Hide" : "Show"} {n} unlisted {n === 1 ? "token" : "tokens"} · anyone can send these{hasList && ", and many are spam"}
        </button>
      )}
      {open && unlisted.rest.map((h) => <UnlistedRow key={h.address} base={base} chainId={chainId} h={h} />)}
      <div className="px-5 py-2.5 font-mono text-[10px] text-zinc-400 md:px-6 dark:text-zinc-500">
        {hasList
          ? "balances read from the chain for every token on the Token List, plus unlisted tokens this address moved recently"
          : "balances read from the chain for the tokens this address moved recently"}
      </div>
    </Board>
  );
}

function UnlistedRow({ base, chainId, h }: { base: string; chainId: string; h: UnlistedHolding }) {
  return (
    <HoldingRow
      href={`${base}/address/${h.address}`}
      mark={
        <span className="flex items-center gap-2" title={`${h.address} · not on the token list`}>
          <TokenLogo address={h.address} chainId={chainId} size={16} />
          <span className="truncate text-zinc-600 dark:text-zinc-300">{h.symbol ?? truncate(h.address, 8)}</span>
          <span className="shrink-0 border border-zinc-200 px-1.5 text-[10px] uppercase tracking-[0.12em] text-zinc-400 dark:border-zinc-800 dark:text-zinc-500">Unlisted</span>
        </span>
      }
      balance={h.decimals === null ? "unknown" : formatTokenAmount(h.amount, h.decimals)}
      symbol={h.symbol ?? ""}
      price="—"
      value="—"
    />
  );
}

function HoldingRow({ mark, balance, symbol, price, value, href }: { mark: React.ReactNode; balance: string; symbol: string; price: string; value: string; href?: string }) {
  const cls = "grid grid-cols-2 items-center gap-x-4 gap-y-1 px-5 py-2.5 md:h-11 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_8rem_10rem] md:py-0 md:px-6";
  const inner = (
    <>
      <span className="min-w-0 font-mono text-[12.5px]">{mark}</span>
      <span className="font-mono text-[12.5px] tabular-nums text-zinc-900 md:text-right dark:text-zinc-50">
        {balance} <span className="text-[11px] text-zinc-400 dark:text-zinc-500">{symbol}</span>
      </span>
      <span className="font-mono text-[12px] tabular-nums text-zinc-500 md:text-right dark:text-zinc-400">{price}</span>
      <span className={cn("font-mono text-[12.5px] tabular-nums md:text-right", value === "—" ? "text-zinc-400 dark:text-zinc-600" : "text-zinc-900 dark:text-zinc-50")}>{value}</span>
    </>
  );
  return href ? (
    <Link href={href} className={cn(cls, "transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900")}>
      {inner}
    </Link>
  ) : (
    <div className={cls}>{inner}</div>
  );
}

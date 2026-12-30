"use client";

import { useMemo, useState } from "react";
import { EvmShell } from "@/components/explorer-v2/EvmShell";
import { Board, DetailSkeleton, SectionHeader, SubjectHeadline } from "@/components/explorer-v2/ui";
import { ageWords, formatTime } from "@/components/explorer-v2/format";
import { FeedDown } from "./bits";
import { useEvmData, useMorePages, usePrice } from "./hooks";
import { EvmContract, useIsContract, useVerifiedContract } from "./EvmContract";
import { EvmToken } from "./EvmToken";
import { TxTable, TransferTable } from "./AddressTables";
import { AddressAtomicTable } from "./AddressAtomicTable";
import { AddressChips, OverviewCards, PillTabs, type Who } from "./AddressOverview";
import { HoldingsTable } from "./HoldingsTable";
import { useAddressBalances } from "./useErc20";
import { useUnlistedHoldings } from "./useUnlistedHoldings";
import { usdValue, useTokenListState, useTokenPrices } from "@/lib/token-list";
import { useChainContext } from "@/app/(home)/explorer/[network]/[chain]/layout.client";
import { ADDRESS_TX_PAGE, knownAddress, type AddressSummary, type Transfer, type TxListResponse, type TxSummary, type TransferListResponse } from "@/lib/evm-explorer";
import { isPchainNetwork } from "@/lib/pchain-explorer";
import { readRpc } from "@/lib/explorer-rpc";

/* An address, laid out like the Etherscan account page: chips that say
   what it is, three cards (what it holds, where its history starts and
   ends, what it is worth), then its transactions, which the page opens
   on. When the address is itself a token contract the page becomes the
   token's. */

type Tab = "txs" | "transfers" | "atomic" | "holdings" | "contract";
const LABELS: Record<Tab, string> = { txs: "Transactions", transfers: "Token Transfers", atomic: "Atomic", holdings: "Holdings", contract: "Contract" };
const TABS = Object.keys(LABELS) as Tab[];

/** ?tab= names a view; anything else opens the transactions */
function tabOf(param: string | undefined): Tab {
  return TABS.includes(param as Tab) ? (param as Tab) : "txs";
}

export function EvmAddress({
  network,
  addr,
  initialTab,
  justVerified,
}: {
  network: string;
  addr: string;
  /** ?tab= opens a view other than the transactions: the verify form sends
   *  ?tab=contract, so a freshly verified contract opens on its source. */
  initialTab?: string;
  /** Set by the verify form's redirect, so the Contract tab knows to wait
   *  for a verification it has just been told about. */
  justVerified?: boolean;
}) {
  const c = useChainContext();
  const base = `/explorer/${network}/${c.chainSlug}`;
  const sym = c.nativeToken ?? "AVAX";
  const me = addr.toLowerCase();
  const [tab, setTabState] = useState<Tab>(() => {
    const param = typeof window !== "undefined" ? (new URLSearchParams(window.location.search).get("tab") ?? initialTab) : initialTab;
    return tabOf(param);
  });
  const setTab = (next: Tab) => {
    setTabState(next);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (next === "txs") url.searchParams.delete("tab");
      else url.searchParams.set("tab", next);
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  };

  const summary = useEvmData<AddressSummary>(c.chainId, `address/${addr}`, undefined, { retry404Ms: 15_000 });
  const txs = useEvmData<TxListResponse>(c.chainId, `address/${addr}/txs`, { limit: ADDRESS_TX_PAGE }, { retryFailedMs: 5_000 });
  const transfers = useEvmData<TransferListResponse>(c.chainId, `address/${addr}/transfers`, { limit: 50 });
  // past the first page, on request, off the API's block cursor
  const txPages = useMorePages<TxSummary>(c.chainId, `address/${addr}/txs`, "transactions", txs.data as unknown as Record<string, unknown> | null, ADDRESS_TX_PAGE);
  const transferPages = useMorePages<Transfer>(c.chainId, `address/${addr}/transfers`, "transfers", transfers.data as unknown as Record<string, unknown> | null);

  // who: a verified record proves a contract; otherwise ask the chain
  const { contract: verified } = useVerifiedContract(c.chainId, addr, { expectVerified: justVerified });
  const hasCode = useIsContract(readRpc(c.chainId, c.rpcUrl), addr);
  const isContract = verified !== null || hasCode === true;
  const fixture = knownAddress(addr, c.chainId);

  // is it a token? the list says so outright; the page shows the token then
  const list = useTokenListState(c.chainId);
  const tokens = list.tokens;
  const listed = tokens.get(me) ?? null;

  // what it holds: native balance from the RPC, and balanceOf across the whole
  // token list. Its recent transfers cannot say what it holds: a busy address
  // moves past a token it still has within the hour
  const liveRpc = readRpc(c.chainId, c.rpcUrl);
  const { price } = usePrice(c.chainId);
  const usd = price?.price ?? null;

  // a listed token's page shows no holdings, so it reads none
  const candidates = useMemo(() => (tokens.has(me) ? [] : [...tokens.keys()]), [tokens, me]);
  const { nativeWei, balances, ready: tokensRead, partial } = useAddressBalances(liveRpc, addr, candidates);
  // a chain with no token list (most L1s) has no candidates: nothing to wait for once the transfers are in
  const balancesReady = tokensRead || (list.state !== "loading" && candidates.length === 0 && !!transfers.data && nativeWei !== null);
  // some of what it holds may be missing: no total can be the whole worth
  const incomplete = partial || list.state === "failed";
  const unlisted = useUnlistedHoldings(liveRpc, c.chainId, addr, transfers.data?.transfers, list, sym);
  const held = useMemo(
    () => [...balances.entries()].map(([a, amount]) => ({ address: a, amount, token: tokens.get(a)! })).filter((h) => h.token),
    [balances, tokens],
  );
  const prices = useTokenPrices(c.chainId, [...held.map((h) => h.address), ...(transfers.data?.transfers ?? []).map((x) => x.token)]);
  const holdings = useMemo(
    () =>
      held
        .map((h) => ({ ...h, usd: usdValue(h.amount, h.token.decimals, prices.get(h.address)) }))
        .sort((a, b) => b.usd - a.usd || Number(b.amount - a.amount)),
    [held, prices],
  );
  const pricedAll = !incomplete && holdings.every((h) => h.usd > 0 || !prices.size) && usd !== null;

  const s = summary.data;
  const loading = summary.loading && !s;
  const error = s ? null : summary.error;

  const hasAtomic = isPchainNetwork(network) && c.chainSlug === "c-chain";
  const tabs: Tab[] = TABS.filter((t) => (t === "contract" ? isContract : t === "atomic" ? hasAtomic : true));
  const activeTab: Tab = (tab === "contract" && !isContract) || (tab === "atomic" && !hasAtomic) ? "txs" : tab;

  // a fixture with an ABI is a precompile: built in, so nothing to verify
  const who: Who = verified ? "Verified contract" : fixture?.abi ? "Precompile" : isContract ? "Contract" : "Account";

  // the first transaction and the first one that sent value in: known only
  // once the whole history is in hand, since the API pages newest first
  const latest = txs.data?.transactions[0];
  const whole = !!txs.data && !txPages.hasMore ? txPages.items : null;
  const first = whole?.[whole.length - 1];
  const fundedBy = whole ? [...whole].reverse().find((t) => t.to.toLowerCase() === me && t.from.toLowerCase() !== me && BigInt(t.value) > 0n) : undefined;

  return (
    <EvmShell network={network}>
      {listed ? (
        <EvmToken network={network} addr={addr} listed={listed} verified={verified} initialTab={initialTab} justVerified={justVerified} />
      ) : (
        <>
          {loading && <DetailSkeleton label="Address" />}
          {error === "not found" && !s && (
            <Board divide={false} className="px-6 py-16 text-center">
              <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-zinc-400 dark:text-zinc-500">Address not found</p>
              <p className="mt-3 break-all font-mono text-[12px] text-zinc-500 dark:text-zinc-400">{addr}</p>
            </Board>
          )}
          {error && error !== "not found" && !s && <FeedDown onRetry={summary.retry} />}
          {s && (
            <div className="flex flex-col gap-10">
              <section className="flex flex-col gap-5">
                <SectionHeader
                  label="Address"
                  action={
                    s.lastSeen ? (
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400" title={formatTime(s.lastSeen)}>
                        Last active {ageWords(s.lastSeen)}
                      </span>
                    ) : undefined
                  }
                />
                <div className="flex flex-col gap-3">
                  <SubjectHeadline value={addr} copyLabel="Copy address" />
                  <AddressChips
                    who={who}
                    name={verified?.name ?? fixture?.label}
                    note={fixture?.note}
                    verifyHref={isContract && !verified && !fixture?.abi ? `${base}/verify/${addr}` : undefined}
                  />
                </div>
                <OverviewCards
                  sym={sym}
                  chainId={c.chainId}
                  base={base}
                  summary={s}
                  nativeWei={nativeWei}
                  price={usd}
                  holdings={holdings}
                  balancesReady={balancesReady}
                  pricedAll={pricedAll}
                  latest={latest}
                  first={first}
                  fundedBy={fundedBy}
                  lastTransfer={transfers.data?.transfers[0]}
                  source={verified ? { name: verified.name, compiler: verified.compilerVersion, open: () => setTab("contract") } : undefined}
                  onHoldings={() => setTab("holdings")}
                />
              </section>

              <section className="flex flex-col gap-4">
                <PillTabs tabs={tabs} active={activeTab} onChange={setTab} labels={LABELS} />
                {activeTab === "contract" ? (
                  <EvmContract network={network} addr={addr} justVerified={justVerified} />
                ) : activeTab === "txs" ? (
                  <TxTable txs={txPages.items} total={s.txCount} rpcUrl={liveRpc} self={addr} base={base} symbol={sym} usd={usd} chainId={c.chainId} tokens={tokens} loading={txs.loading} error={txs.error} retry={txs.retry} more={{ onMore: txPages.more, hasMore: txPages.hasMore, loading: txPages.loadingMore }} />
                ) : activeTab === "transfers" ? (
                  <TransferTable transfers={transferPages.items} self={addr} base={base} chainId={c.chainId} tokens={tokens} prices={prices} loading={transfers.loading} error={transfers.error} retry={transfers.retry} rpcUrl={readRpc(c.chainId, c.rpcUrl)} more={{ onMore: transferPages.more, hasMore: transferPages.hasMore, loading: transferPages.loadingMore }} />
                ) : activeTab === "atomic" ? (
                  <AddressAtomicTable network={network} addr={addr} base={base} usd={usd} />
                ) : (
                  <HoldingsTable base={base} chainId={c.chainId} sym={sym} nativeWei={nativeWei} usd={usd} holdings={holdings} prices={prices} ready={balancesReady} incomplete={incomplete} hasList={tokens.size > 0} unlisted={unlisted} />
                )}
              </section>
            </div>
          )}
        </>
      )}
    </EvmShell>
  );
}

import { NextRequest, NextResponse } from "next/server";
import { readTokenList } from "@/lib/token-list.server";

// Token metadata for one EVM chain, from its Token List
// (lib/token-list.server.ts). The client uses it to name token contracts,
// scale amounts, and draw logos.

export async function GET(_req: NextRequest, { params }: { params: Promise<{ chainId: string }> }) {
  const { chainId } = await params;
  try {
    const tokens = await readTokenList(chainId);
    if (!tokens) {
      return NextResponse.json({ tokens: {} }, { headers: { "Cache-Control": "public, max-age=86400" } });
    }
    return NextResponse.json(
      { tokens, count: Object.keys(tokens).length },
      { headers: { "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800" } },
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "token list unavailable" },
      { status: 502 },
    );
  }
}

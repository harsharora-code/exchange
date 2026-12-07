import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@repo/db/client";
import {
  MarketDataError,
  parseMarketQuery,
  readPublicMarketSnapshot,
} from "@repo/db/market-data";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  try {
    const data = await readPublicMarketSnapshot(
      getPrisma(),
      parseMarketQuery(request.nextUrl.searchParams),
    );
    return NextResponse.json(
      { data },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (!(error instanceof MarketDataError))
      console.error("Public market snapshot unavailable", error);
    return NextResponse.json(
      {
        error:
          error instanceof MarketDataError
            ? error.message
            : "Market data is temporarily unavailable.",
      },
      {
        status: error instanceof MarketDataError ? error.status : 503,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}

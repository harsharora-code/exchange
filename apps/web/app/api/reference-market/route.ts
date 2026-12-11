import { NextRequest, NextResponse } from "next/server";
import {
  findReferenceMarket,
  referenceIntervals,
  type ReferenceMarketSnapshot,
} from "@repo/db/reference-market";
import type { CandleInterval } from "@repo/db/market-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function resultRow(result: Record<string, unknown>) {
  const key = Object.keys(result).find((value) => value !== "last");
  return key ? result[key] : undefined;
}

async function readKraken(url: URL) {
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error("Kraken reference feed unavailable");
  const payload = (await response.json()) as {
    error?: unknown;
    result?: Record<string, unknown>;
  };
  if (
    !payload.result ||
    (Array.isArray(payload.error) && payload.error.length > 0) ||
    (typeof payload.error === "string" && payload.error.length > 0)
  )
    throw new Error("Kraken reference feed unavailable");
  return payload.result;
}

export async function GET(request: NextRequest) {
  const marketId = request.nextUrl.searchParams.get("marketId") ?? "";
  const interval = request.nextUrl.searchParams.get("interval") ?? "1H";
  const market = findReferenceMarket(marketId);
  if (!market || !Object.hasOwn(referenceIntervals, interval))
    return NextResponse.json(
      { error: "Unknown reference market or candle interval." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );

  try {
    const tickerUrl = new URL("https://api.kraken.com/0/public/Ticker");
    tickerUrl.searchParams.set("pair", market.restPair);
    const ohlcUrl = new URL("https://api.kraken.com/0/public/OHLC");
    ohlcUrl.searchParams.set("pair", market.restPair);
    ohlcUrl.searchParams.set(
      "interval",
      String(referenceIntervals[interval as CandleInterval]),
    );
    const [tickerResult, ohlcResult] = await Promise.all([
      readKraken(tickerUrl),
      readKraken(ohlcUrl),
    ]);
    const ticker = resultRow(tickerResult) as
      { a?: unknown[]; b?: unknown[]; c?: unknown[] } | undefined;
    const rawCandles = resultRow(ohlcResult);
    if (!ticker || !Array.isArray(rawCandles))
      throw new Error("Kraken reference feed unavailable");

    const candles = rawCandles
      .slice(-300)
      .flatMap((row): ReferenceMarketSnapshot["candles"] => {
        if (!Array.isArray(row) || row.length < 8) return [];
        const time = Number(row[0]);
        if (!Number.isFinite(time)) return [];
        return [
          {
            time: Math.floor(time),
            open: String(row[1]),
            high: String(row[2]),
            low: String(row[3]),
            close: String(row[4]),
            volume: String(row[6]),
            trades: String(row[7]),
          },
        ];
      });
    const lastPrice = String(ticker.c?.[0] ?? candles.at(-1)?.close ?? "");
    if (!lastPrice || !Number.isFinite(Number(lastPrice)))
      throw new Error("Kraken reference price unavailable");
    const data: ReferenceMarketSnapshot = {
      source: "Kraken Spot",
      marketId,
      providerSymbol: market.providerSymbol,
      quoteCurrency: "USD",
      interval: interval as CandleInterval,
      asOf: new Date().toISOString(),
      lastPrice,
      bid: ticker.b?.[0] == null ? null : String(ticker.b[0]),
      ask: ticker.a?.[0] == null ? null : String(ticker.a[0]),
      candles,
    };
    return NextResponse.json(
      { data },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { error: "Kraken reference prices are temporarily unavailable." },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}

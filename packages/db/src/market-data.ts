import { Prisma, type PrismaClient } from "./client";
import {
  candleIntervals,
  type MarketQuery,
  type PublicTicker,
  type PublicMarketSnapshot,
} from "./market-data-types";

export class MarketDataError extends Error {
  constructor(
    message: string,
    public status: number = 400,
  ) {
    super(message);
  }
}
export function parseMarketQuery(params: URLSearchParams): MarketQuery {
  const allowed = ["marketId", "interval", "group"];
  if (
    [...params.keys()].some(
      (key) => !allowed.includes(key) || params.getAll(key).length !== 1,
    )
  )
    throw new MarketDataError("Unknown or repeated market parameter.");
  const marketId = params.get("marketId") ?? undefined;
  const interval = params.get("interval") ?? "1H";
  const group = params.get("group") ?? undefined;
  if (
    marketId !== undefined &&
    !/^[A-Z0-9]{1,12}_[A-Z0-9]{1,12}$/.test(marketId)
  )
    throw new MarketDataError("Invalid market ID.");
  if (
    !(interval in candleIntervals) ||
    !Object.hasOwn(candleIntervals, interval)
  )
    throw new MarketDataError("Unsupported candle interval.");
  if (
    group !== undefined &&
    (!/^(?:0|[1-9]\d{0,11})(?:\.\d{1,18})?$/.test(group) ||
      new Prisma.Decimal(group).lte(0))
  )
    throw new MarketDataError("Invalid price grouping.");
  if (!marketId && (params.has("interval") || group !== undefined))
    throw new MarketDataError("A market is required for interval or grouping.");
  return {
    marketId,
    interval: interval as MarketQuery["interval"],
    group:
      group === undefined ? undefined : new Prisma.Decimal(group).toFixed(),
  };
}
type Tx = Prisma.TransactionClient;
type Numeric = Prisma.Decimal;
const decimal = (value: Numeric | null) => value?.toString() ?? null;

async function tickers(
  tx: Tx,
  asOf: Date,
  marketId?: string,
): Promise<PublicTicker[]> {
  const since = new Date(asOf.getTime() - 86400000);
  const rows = await tx.$queryRaw<
    {
      marketId: string;
      base: string;
      quote: string;
      baseName: string;
      priceIncrement: Numeric;
      quantityIncrement: Numeric;
      minOrderValue: Numeric;
      lastPrice: Numeric | null;
      lastTradeAt: Date | null;
      change24h: Numeric | null;
      changePercent24h: Numeric | null;
      high24h: Numeric | null;
      low24h: Numeric | null;
      volumeBase24h: Numeric;
      volumeQuote24h: Numeric;
      tradeCount24h: bigint;
      sparkline: Numeric[] | null;
    }[]
  >`
    SELECT m."id" AS "marketId", m."baseAssetCode" AS base, m."quoteAssetCode" AS quote,
      a."name" AS "baseName", m."priceIncrement", m."quantityIncrement", m."minOrderValue",
      last."price" AS "lastPrice", last."createdAt" AS "lastTradeAt",
      last."price" - COALESCE(previous."price", first."price") AS "change24h",
      (last."price" - COALESCE(previous."price", first."price")) * 100 /
        NULLIF(COALESCE(previous."price", first."price"), 0) AS "changePercent24h",
      day.high AS "high24h", day.low AS "low24h", COALESCE(day.volume, 0) AS "volumeBase24h",
      COALESCE(day.quote_volume, 0) AS "volumeQuote24h", day.count AS "tradeCount24h", points.prices AS sparkline
    FROM "Market" m JOIN "Asset" a ON a."code" = m."baseAssetCode"
    JOIN "Asset" q ON q."code" = m."quoteAssetCode"
    LEFT JOIN LATERAL (SELECT "price", "createdAt" FROM "Trade" WHERE "marketId" = m."id" AND "createdAt" <= ${asOf}
      ORDER BY "ordinal" DESC LIMIT 1) last ON true
    LEFT JOIN LATERAL (SELECT "price" FROM "Trade" WHERE "marketId" = m."id" AND "createdAt" < ${since}
      ORDER BY "ordinal" DESC LIMIT 1) previous ON true
    LEFT JOIN LATERAL (SELECT "price" FROM "Trade" WHERE "marketId" = m."id" AND "createdAt" >= ${since} AND "createdAt" <= ${asOf}
      ORDER BY "ordinal" ASC LIMIT 1) first ON true
    LEFT JOIN LATERAL (SELECT MAX("price") high, MIN("price") low, SUM("quantity") volume,
      SUM("price" * "quantity") quote_volume, COUNT(*) count FROM "Trade"
      WHERE "marketId" = m."id" AND "createdAt" >= ${since} AND "createdAt" <= ${asOf}) day ON true
    LEFT JOIN LATERAL (SELECT array_agg(price ORDER BY bucket_hour) prices FROM (
      SELECT DISTINCT ON (date_trunc('hour', "createdAt")) date_trunc('hour', "createdAt") AS bucket_hour, "price" price
      FROM "Trade" WHERE "marketId" = m."id" AND "createdAt" >= ${since} AND "createdAt" <= ${asOf}
      ORDER BY date_trunc('hour', "createdAt"), "ordinal" DESC
    ) hourly) points ON true
    WHERE m."active" AND a."active" AND q."active" ${marketId ? Prisma.sql`AND m."id" = ${marketId}` : Prisma.empty}
    ORDER BY m."id" LIMIT 100`;
  return rows.map((row) => ({
    ...row,
    priceIncrement: row.priceIncrement.toString(),
    quantityIncrement: row.quantityIncrement.toString(),
    minOrderValue: row.minOrderValue.toString(),
    lastPrice: decimal(row.lastPrice),
    lastTradeAt: row.lastTradeAt?.toISOString() ?? null,
    change24h: decimal(row.change24h),
    changePercent24h: decimal(row.changePercent24h),
    high24h: decimal(row.high24h),
    low24h: decimal(row.low24h),
    volumeBase24h: row.volumeBase24h.toString(),
    volumeQuote24h: row.volumeQuote24h.toString(),
    tradeCount24h: row.tradeCount24h.toString(),
    sparkline: (row.sparkline ?? []).map((value) => value.toString()),
  }));
}

/** Full replacement snapshots: one MVCC view of sequence, resting liquidity and executions. */
export async function readPublicMarketSnapshot(
  database: PrismaClient,
  query: MarketQuery,
): Promise<PublicMarketSnapshot> {
  return database.$transaction(
    async (tx) => {
      const clock = await tx.$queryRaw<
        { now: Date }[]
      >`SELECT clock_timestamp() AS now`;
      const asOf = clock[0]!.now;
      const sequence =
        (
          await tx.engineState.findUnique({ where: { id: "spot" } })
        )?.sequence.toString() ?? "0";
      const list = await tickers(tx, asOf, query.marketId);
      const result: PublicMarketSnapshot = {
        type: "MARKET_SNAPSHOT",
        version: 1,
        sequence,
        asOf: asOf.toISOString(),
        marketId: query.marketId ?? null,
        interval: query.interval,
        group: null,
        tickers: list,
        book: null,
        trades: [],
        candles: [],
      };
      if (!query.marketId) return result;
      const market = list[0];
      if (!market) throw new MarketDataError("Market is unavailable.", 404);
      const group = new Prisma.Decimal(query.group ?? market.priceIncrement);
      if (
        group.lt(market.priceIncrement) ||
        !group.mod(market.priceIncrement).isZero()
      )
        throw new MarketDataError(
          "Grouping must be a multiple of the market price increment.",
        );
      result.group = group.toFixed();
      const levels = await tx.$queryRaw<
        {
          side: "BUY" | "SELL";
          price: Numeric;
          quantity: Numeric;
          total: Numeric;
        }[]
      >`
      WITH grouped AS (
        SELECT "side", (div("price", ${group}::numeric) + CASE WHEN "side" = 'SELL' AND mod("price", ${group}::numeric) <> 0 THEN 1 ELSE 0 END) * ${group}::numeric price,
          SUM("quantity" - "filledQuantity") quantity
        FROM "Order" WHERE "marketId" = ${query.marketId} AND "type" = 'LIMIT'
          AND "status" IN ('OPEN', 'PARTIALLY_FILLED') GROUP BY "side", 2
      ), ranked AS (
        SELECT *, row_number() OVER (PARTITION BY "side" ORDER BY CASE WHEN "side" = 'BUY' THEN -price ELSE price END) position,
          SUM(quantity) OVER (PARTITION BY "side" ORDER BY CASE WHEN "side" = 'BUY' THEN -price ELSE price END) total FROM grouped
      ) SELECT "side", price, quantity, total FROM ranked WHERE position <= 50 ORDER BY "side", position`;
      const side = (name: "BUY" | "SELL") =>
        levels
          .filter((row) => row.side === name)
          .map(
            (row) =>
              [
                row.price.toString(),
                row.quantity.toString(),
                row.total.toString(),
              ] as [string, string, string],
          );
      result.book = { bids: side("BUY"), asks: side("SELL") };
      const trades = await tx.trade.findMany({
        where: { marketId: query.marketId, createdAt: { lte: asOf } },
        orderBy: { ordinal: "desc" },
        take: 50,
        select: {
          id: true,
          ordinal: true,
          price: true,
          quantity: true,
          createdAt: true,
          takerOrder: { select: { side: true } },
        },
      });
      result.trades = trades.map((row) => ({
        id: row.id,
        ordinal: row.ordinal.toString(),
        price: row.price.toString(),
        quantity: row.quantity.toString(),
        side: row.takerOrder.side,
        createdAt: row.createdAt.toISOString(),
      }));
      const seconds = candleIntervals[query.interval];
      const from = new Date(
        (Math.floor(asOf.getTime() / 1000 / seconds) - 199) * seconds * 1000,
      );
      const candles = await tx.$queryRaw<
        {
          time: bigint;
          open: Numeric;
          high: Numeric;
          low: Numeric;
          close: Numeric;
          volume: Numeric;
          quoteVolume: Numeric;
          trades: bigint;
        }[]
      >`
      WITH bucketed AS (
        SELECT FLOOR(EXTRACT(EPOCH FROM "createdAt") / ${seconds})::bigint * ${seconds} AS time,
          "ordinal", "price", "quantity" FROM "Trade"
        WHERE "marketId" = ${query.marketId} AND "createdAt" >= ${from} AND "createdAt" <= ${asOf}
      ), ranked AS (
        SELECT *, row_number() OVER (PARTITION BY time ORDER BY "ordinal") rn_first,
          row_number() OVER (PARTITION BY time ORDER BY "ordinal" DESC) rn_last FROM bucketed
      ) SELECT time, MAX("price") FILTER (WHERE rn_first = 1) open, MAX("price") high, MIN("price") low,
        MAX("price") FILTER (WHERE rn_last = 1) close, SUM("quantity") volume,
        SUM("price" * "quantity") AS "quoteVolume", COUNT(*) trades FROM ranked GROUP BY time ORDER BY time`;
      result.candles = candles.map((row) => ({
        time: Number(row.time),
        open: row.open.toString(),
        high: row.high.toString(),
        low: row.low.toString(),
        close: row.close.toString(),
        volume: row.volume.toString(),
        quoteVolume: row.quoteVolume.toString(),
        trades: row.trades.toString(),
      }));
      return result;
    },
    { isolationLevel: "RepeatableRead", timeout: 10000 },
  );
}

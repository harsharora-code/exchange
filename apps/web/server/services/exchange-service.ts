import type {
  AccountSnapshot,
  ExchangeFill,
  ExchangeService,
} from "../../lib/exchange/types";
import { HttpError } from "../utils/http-error";
import { ensureTradingUser, getPrisma, Prisma } from "@repo/db/client";
import { createHash } from "node:crypto";
import { toExchangeOrder } from "../repositories/order-mapper";
import { enqueueOrder } from "../queues/order-queue";
/** Persist an order and its durable command atomically. Matching belongs to apps/engine. */
export const createOrder: ExchangeService["createOrder"] = async (
  userId,
  input,
) => {
  const prisma = getPrisma();
  const { marketId, side, type, quantity, price, postOnly, idempotencyKey } =
    input;
  const requestHash = createHash("sha256")
    .update(
      JSON.stringify({
        marketId,
        side,
        type,
        quantity: new Prisma.Decimal(quantity).toFixed(),
        price: type === "LIMIT" ? new Prisma.Decimal(price!).toFixed() : null,
        postOnly,
      }),
    )
    .digest("hex");

  const where = { userId_idempotencyKey: { userId, idempotencyKey } };
  const assertSameRequest = (savedHash: string) => {
    if (savedHash !== requestHash)
      throw new HttpError(
        409,
        "This idempotency key was already used for a different order.",
        "IDEMPOTENCY_CONFLICT",
      );
  };
  let response;
  try {
    response = await prisma.$transaction(async (tx) => {
      await ensureTradingUser(userId, tx);
      const existing = await tx.order.findUnique({ where });
      if (existing) {
        assertSameRequest(existing.requestHash);
        return existing;
      }
      const market = await tx.market.findUnique({ where: { id: marketId } });
      if (!market)
        throw new HttpError(400, "Unknown market.", "UNKNOWN_MARKET");
      const order = await tx.order.create({
        data: {
          userId,
          marketId,
          side,
          type,
          quantity,
          price: type === "LIMIT" ? price! : null,
          postOnly,
          idempotencyKey,
          requestHash,
          status: "PENDING",
        },
      });
      await tx.engineCommand.create({
        data: {
          key: `process:${order.id}`,
          type: "PROCESS_ORDER",
          orderId: order.id,
        },
      });
      return order;
    });
  } catch (error) {
    // Two concurrent requests can both see no order. The unique key chooses one.
    if (
      !(error instanceof Prisma.PrismaClientKnownRequestError) ||
      error.code !== "P2002"
    )
      throw error;
    const existing = await prisma.order.findUnique({ where });
    if (!existing) throw error;
    assertSameRequest(existing.requestHash);
    response = existing;
  }

  // Publish only after the SQL transaction has committed.
  if (response.status === "PENDING") {
    try {
      await enqueueOrder(response.id, response.marketId);
    } catch {
      // The engine retries the committed SQL command outbox when Redis returns.
      console.warn(
        "Order committed; Stream publishing failed. The command outbox will retry.",
      );
    }
  }
  return toExchangeOrder(response);
};
export const cancelOrder: ExchangeService["cancelOrder"] = async (
  userId,
  orderId,
) => {
  const prisma = getPrisma();
  const order = await getOrder(userId, orderId);
  if (!order) throw new HttpError(404, "Order not found.");
  if (["FILLED", "CANCELLED", "REJECTED"].includes(order.status)) return;
  await prisma.engineCommand.upsert({
    where: { key: `cancel:${orderId}` },
    update: {},
    create: { key: `cancel:${orderId}`, type: "CANCEL_ORDER", orderId },
  });
  try {
    await enqueueOrder(orderId, order.marketId, "CANCEL_ORDER");
  } catch {
    console.warn(
      "Cancellation committed; the command outbox will retry Stream publishing.",
    );
  }
};
export const getOrder: ExchangeService["getOrder"] = async (
  userId,
  orderId,
) => {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      orderId,
    )
  )
    return null;
  const order = await getPrisma().order.findFirst({
    where: { id: orderId, userId },
  });
  return order ? toExchangeOrder(order) : null;
};
export const getDepth: ExchangeService["getDepth"] = async (symbol) =>
  getPrisma().$transaction(
    async (tx) => {
      if (!(await tx.market.findUnique({ where: { id: symbol } })))
        throw new HttpError(404, "Market not found.");
      const state = await tx.engineState.findUnique({ where: { id: "spot" } });
      // Aggregate in SQL so Decimal's default precision cannot round a large book sum.
      const levels = await tx.$queryRaw<
        {
          side: "BUY" | "SELL";
          price: Prisma.Decimal;
          quantity: Prisma.Decimal;
        }[]
      >`
      SELECT "side", "price", SUM("quantity" - "filledQuantity") AS "quantity"
      FROM "Order" WHERE "marketId" = ${symbol}
        AND "type" = 'LIMIT' AND "status" IN ('OPEN', 'PARTIALLY_FILLED')
      GROUP BY "side", "price" ORDER BY "price" ASC`;
      const asks = levels.filter((level) => level.side === "SELL").slice(0, 50);
      const bids = levels
        .filter((level) => level.side === "BUY")
        .reverse()
        .slice(0, 50);
      const pair = (level: (typeof levels)[number]): [string, string] => [
        level.price.toString(),
        level.quantity.toString(),
      ];
      return {
        marketId: symbol,
        sequence: (state?.sequence ?? 0n).toString(),
        bids: bids.map(pair),
        asks: asks.map(pair),
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
export const getBalances: ExchangeService["getBalances"] = async (userId) => {
  return readBalances(getPrisma(), userId);
};
type AccountReader = Pick<
  Prisma.TransactionClient,
  "balance" | "order" | "trade"
>;
async function readBalances(database: AccountReader, userId: string) {
  const rows = await database.balance.findMany({
    where: { userId },
    orderBy: { assetCode: "asc" },
  });
  return rows.map((row) => ({
    asset: row.assetCode,
    available: row.available.toString(),
    reserved: row.reserved.toString(),
  }));
}
export const getOrders: ExchangeService["getOrders"] = async (userId) => {
  return readOrders(getPrisma(), userId);
};
async function readOrders(database: AccountReader, userId: string) {
  const rows = await database.order.findMany({
    where: { userId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 200,
  });
  return rows.map(toExchangeOrder);
}
export const getFills: ExchangeService["getFills"] = async (userId) => {
  return readFills(getPrisma(), userId);
};
async function readFills(
  database: AccountReader,
  userId: string,
): Promise<ExchangeFill[]> {
  const rows = await database.trade.findMany({
    where: { OR: [{ makerOrder: { userId } }, { takerOrder: { userId } }] },
    include: {
      makerOrder: { select: { userId: true, side: true } },
      takerOrder: { select: { side: true } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 200,
  });
  return rows.map((row) => ({
    id: row.id,
    marketId: row.marketId,
    side:
      row.makerOrder.userId === userId
        ? row.makerOrder.side
        : row.takerOrder.side,
    price: row.price.toString(),
    quantity: row.quantity.toString(),
    createdAt: row.createdAt.toISOString(),
  }));
}

/** One consistent financial snapshot and the inbox position it already covers. */
export async function getAccountSnapshot(
  userId: string,
): Promise<AccountSnapshot> {
  return getPrisma().$transaction(
    async (tx) => {
      const [orders, balances, fills, latest] = await Promise.all([
        readOrders(tx, userId),
        readBalances(tx, userId),
        readFills(tx, userId),
        tx.userEngineEvent.findFirst({
          where: { userId },
          orderBy: { id: "desc" },
          select: { id: true },
        }),
      ]);
      return {
        userId,
        orders,
        balances,
        fills,
        cursor: latest?.id.toString() ?? "0",
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}

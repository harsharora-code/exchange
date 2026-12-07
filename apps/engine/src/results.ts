import { Prisma, type PrismaClient } from "@repo/db/client";
import { publishEngineResult, type EngineResult } from "@repo/redis/results";

/** Snapshot results inside the settlement transaction, including affected makers. */
export async function saveEngineResult(
  tx: Prisma.TransactionClient,
  command: {
    id: bigint;
    type: "PROCESS_ORDER" | "CANCEL_ORDER";
    orderId: string;
  },
  sequence: bigint,
  processedAt: Date,
  wasPending: boolean,
) {
  const primary = await tx.order.findUniqueOrThrow({
    where: { id: command.orderId },
  });
  // A retried terminal-order command must not re-emit its historical trades.
  const trades =
    command.type === "PROCESS_ORDER" && wasPending
      ? await tx.trade.findMany({
          where: { takerOrderId: command.orderId },
          orderBy: [
            { price: primary.side === "BUY" ? "asc" : "desc" },
            { makerOrder: { sequence: "asc" } },
          ],
        })
      : [];
  const ids = [command.orderId, ...trades.map((trade) => trade.makerOrderId)];
  const orders = await tx.order.findMany({
    where: { id: { in: ids } },
    orderBy: { id: "asc" },
  });
  const market = await tx.market.findUniqueOrThrow({
    where: { id: primary.marketId },
  });
  const balances = await tx.balance.findMany({
    where: {
      userId: { in: [...new Set(orders.map((order) => order.userId))] },
      assetCode: { in: [market.baseAssetCode, market.quoteAssetCode] },
    },
    orderBy: [{ userId: "asc" }, { assetCode: "asc" }],
  });
  const result: EngineResult = {
    version: 1,
    type: "ENGINE_RESULT",
    eventId: `engine:${command.id}`,
    sequence: sequence.toString(),
    commandId: command.id.toString(),
    commandType: command.type,
    orderId: primary.id,
    userId: primary.userId,
    marketId: primary.marketId,
    idempotencyKey: primary.idempotencyKey,
    processedAt: processedAt.toISOString(),
    orders: orders.map((order) => ({
      id: order.id,
      userId: order.userId,
      marketId: order.marketId,
      side: order.side,
      type: order.type,
      status: order.status,
      quantity: order.quantity.toString(),
      filledQuantity: order.filledQuantity.toString(),
      price: order.price?.toString() ?? null,
      sequence: order.sequence?.toString() ?? null,
      reason: order.reason,
    })),
    trades: trades.map((trade) => ({
      id: trade.id,
      marketId: trade.marketId,
      makerOrderId: trade.makerOrderId,
      takerOrderId: trade.takerOrderId,
      price: trade.price.toString(),
      quantity: trade.quantity.toString(),
      createdAt: trade.createdAt.toISOString(),
    })),
    balances: balances.map((row) => ({
      userId: row.userId,
      asset: row.assetCode,
      available: row.available.toString(),
      reserved: row.reserved.toString(),
      version: row.version,
    })),
  };
  await tx.engineEvent.create({
    data: { sequence, commandId: command.id, payload: result },
  });
}

/** Publish in sequence across workers; acknowledge SQL only after Redis accepts it. */
export async function publishNextResult(
  prisma: PrismaClient,
  publish: (result: EngineResult) => Promise<string> = publishEngineResult,
): Promise<boolean> {
  return prisma.$transaction(
    async (tx) => {
      // Separate from the matching lock: a Redis outage never holds up settlement.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(196609, 2)::text`;
      const event = await tx.engineEvent.findFirst({
        where: { publishedAt: null },
        orderBy: { sequence: "asc" },
      });
      if (!event) return false;
      const redisId = await publish(event.payload as unknown as EngineResult);
      if (redisId !== `${event.sequence}-0`)
        throw new Error("Publisher returned an unexpected stream ID");
      await tx.engineEvent.update({
        where: { sequence: event.sequence },
        data: { redisId, publishedAt: new Date() },
      });
      return true;
    },
    { isolationLevel: "ReadCommitted", maxWait: 10000, timeout: 15000 },
  );
}

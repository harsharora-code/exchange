import { createHash } from "node:crypto";
import type { PrismaClient } from "@repo/db/client";
import type { EngineResult, UserEngineResult } from "@repo/redis/results";
import { InvalidResult } from "./protocol";

// JSONB does not preserve object key order. Hash semantic JSON, not raw bytes.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
const hash = (value: unknown) =>
  createHash("sha256").update(canonical(value)).digest("hex");

function privateResults(result: EngineResult) {
  return [...new Set(result.orders.map((order) => order.userId))].map(
    (userId) => {
      const orders = result.orders.filter((order) => order.userId === userId);
      const ids = new Set(orders.map((order) => order.id));
      const payload: UserEngineResult = {
        version: 1,
        type: "USER_ENGINE_RESULT",
        eventId: result.eventId,
        sequence: result.sequence,
        commandType: result.commandType,
        marketId: result.marketId,
        processedAt: result.processedAt,
        request:
          userId === result.userId
            ? {
                commandId: result.commandId,
                orderId: result.orderId,
                idempotencyKey: result.idempotencyKey,
              }
            : null,
        orders: orders.map(({ userId: _userId, ...order }) => order),
        balances: result.balances
          .filter((balance) => balance.userId === userId)
          .map(({ userId: _userId, ...balance }) => balance),
        trades: result.trades
          .filter(
            (trade) =>
              ids.has(trade.makerOrderId) || ids.has(trade.takerOrderId),
          )
          .map((trade) => {
            const orderId = ids.has(trade.makerOrderId)
              ? trade.makerOrderId
              : trade.takerOrderId;
            return {
              id: trade.id,
              marketId: trade.marketId,
              orderId,
              side: orders.find((order) => order.id === orderId)!.side,
              price: trade.price,
              quantity: trade.quantity,
              createdAt: trade.createdAt,
            };
          }),
      };
      return {
        userId,
        sequence: BigInt(result.sequence),
        eventId: result.eventId,
        payload,
      };
    },
  );
}

/** Dedup receipt and private inbox updates commit together, before XACK. */
export async function handleEngineResult(
  prisma: PrismaClient,
  group: string,
  result: EngineResult,
): Promise<boolean> {
  const source = await prisma.engineEvent.findUnique({
    where: { sequence: BigInt(result.sequence) },
  });
  if (!source)
    throw new InvalidResult("Engine result has no authoritative SQL event");
  const payloadHash = hash(result);
  if (
    hash(source.payload) !== payloadHash ||
    source.commandId.toString() !== result.commandId
  )
    throw new InvalidResult(
      "Engine result does not match its authoritative SQL event",
    );
  return prisma.$transaction(
    async (tx) => {
      // Serialize inbox ID allocation until commit. A recovered older engine
      // event gets a later delivery cursor, so paginated readers cannot miss it.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(196609, 3)::text`;
      const created = await tx.resultReceipt.createMany({
        data: {
          consumerGroup: group,
          eventId: result.eventId,
          sequence: source.sequence,
          payloadHash,
        },
        skipDuplicates: true,
      });
      if (!created.count) {
        const existing = await tx.resultReceipt.findUnique({
          where: {
            consumerGroup_eventId: {
              consumerGroup: group,
              eventId: result.eventId,
            },
          },
        });
        if (
          !existing ||
          existing.payloadHash !== payloadHash ||
          existing.sequence !== source.sequence
        )
          throw new InvalidResult("Conflicting consumer receipt");
        return false;
      }
      await tx.userEngineEvent.createMany({
        data: privateResults(result),
        skipDuplicates: true,
      });
      return true;
    },
    { isolationLevel: "ReadCommitted", maxWait: 10000, timeout: 15000 },
  );
}

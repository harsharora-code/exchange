import { z } from "zod";
import { Prisma } from "@repo/db/client";
import type { EngineResult, RawResultEntry } from "@repo/redis/results";

export class InvalidResult extends Error {}
const sequence = z
  .string()
  .regex(/^[1-9]\d*$/)
  .max(19)
  .refine(
    (value) =>
      value.length <= 19 &&
      /^[1-9]\d*$/.test(value) &&
      BigInt(value) <= 9223372036854775807n,
  );
const amount = z
  .string()
  .max(80)
  .refine((value) => {
    if (value.length > 80) return false;
    try {
      const number = new Prisma.Decimal(value);
      return (
        number.isFinite() &&
        number.gte(0) &&
        number.lt("100000000000000000000") &&
        number.decimalPlaces() <= 18
      );
    } catch {
      return false;
    }
  });
const positive = amount.refine((value) => new Prisma.Decimal(value).gt(0));
const market = z
  .string()
  .max(40)
  .regex(/^[A-Z0-9]+_[A-Z0-9]+$/);
const schema = z.strictObject({
  version: z.literal(1),
  type: z.literal("ENGINE_RESULT"),
  eventId: z.string().max(64),
  sequence,
  commandId: sequence,
  commandType: z.enum(["PROCESS_ORDER", "CANCEL_ORDER"]),
  orderId: z.uuid(),
  userId: z.uuid(),
  marketId: market,
  idempotencyKey: z.uuid(),
  processedAt: z.iso.datetime(),
  orders: z
    .array(
      z.strictObject({
        id: z.uuid(),
        userId: z.uuid(),
        marketId: market,
        side: z.enum(["BUY", "SELL"]),
        type: z.enum(["LIMIT", "MARKET"]),
        status: z.enum([
          "PENDING",
          "OPEN",
          "PARTIALLY_FILLED",
          "FILLED",
          "CANCELLED",
          "REJECTED",
        ]),
        quantity: positive,
        filledQuantity: amount,
        price: positive.nullable(),
        sequence: sequence.nullable(),
        reason: z.string().max(64).nullable(),
      }),
    )
    .min(1)
    .max(101),
  trades: z
    .array(
      z.strictObject({
        id: z.uuid(),
        marketId: market,
        makerOrderId: z.uuid(),
        takerOrderId: z.uuid(),
        price: positive,
        quantity: positive,
        createdAt: z.iso.datetime(),
      }),
    )
    .max(100),
  balances: z
    .array(
      z.strictObject({
        userId: z.uuid(),
        asset: z.string().min(1).max(12),
        available: amount,
        reserved: amount,
        version: z.number().int().min(0).max(2147483647),
      }),
    )
    .max(202),
});

export function decodeResult(entry: RawResultEntry): EngineResult {
  try {
    const raw = entry.message.payload;
    if (!raw || Buffer.byteLength(raw) > 2 * 1024 * 1024) throw new Error();
    const result = schema.parse(JSON.parse(raw));
    if (
      entry.id !== `${result.sequence}-0` ||
      result.eventId !== `engine:${result.commandId}`
    )
      throw new Error();
    const primary = result.orders.find((order) => order.id === result.orderId);
    if (
      !primary ||
      primary.userId !== result.userId ||
      result.orders.some((order) => order.marketId !== result.marketId)
    )
      throw new Error();
    return result;
  } catch {
    throw new InvalidResult("Malformed or unsupported engine result");
  }
}

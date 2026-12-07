import type { Prisma } from "@repo/db/client";
import type { ExchangeOrder } from "../../lib/exchange/types";
type StoredOrder = {
  id: string;
  marketId: string;
  side: ExchangeOrder["side"];
  type: ExchangeOrder["type"];
  price: Prisma.Decimal | null;
  quantity: Prisma.Decimal;
  filledQuantity: Prisma.Decimal;
  status: ExchangeOrder["status"];
  createdAt: Date;
  reason?: string | null;
};
/** Convert database decimals/dates to the string-based API contract before JSON. */
export function toExchangeOrder(order: StoredOrder): ExchangeOrder {
  return {
    id: order.id,
    marketId: order.marketId,
    side: order.side,
    type: order.type,
    price: order.price?.toString() ?? null,
    quantity: order.quantity.toString(),
    filledQuantity: order.filledQuantity.toString(),
    status: order.status,
    createdAt: order.createdAt.toISOString(),
    reason: order.reason ?? null,
  };
}

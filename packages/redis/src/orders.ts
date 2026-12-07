import { publishOnce, streamNames } from "./streams";

export const ORDER_QUEUE = "exchange:orders";
export type OrderMessage = {
  type: "PROCESS_ORDER" | "CANCEL_ORDER";
  orderId: string;
  marketId: string;
};

/** Durable Redis Stream notification. SQL commits the request/outbox first. */
export async function enqueueOrder(
  orderId: string,
  marketId: string,
  type: OrderMessage["type"] = "PROCESS_ORDER",
) {
  return publishOnce(streamNames().orders, `${type}:${orderId}`, {
    type,
    orderId,
    marketId,
  } satisfies OrderMessage);
}

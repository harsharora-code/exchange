import { Prisma, type PrismaClient } from "@repo/db/client";
import type { EngineResult } from "@repo/redis/results";
import { d } from "./money";
export type ExecutionPlan = {
  version: 1;
  type: "PERSIST_EXECUTION";
  commandId: string;
  expectedSequence: string;
  makerIds: string[];
  matches: { makerId: string; price: string; quantity: string }[];
  remainingQuantity: string;
  stop: string | null;
};
type Resting = {
  id: string;
  userId: string;
  marketId: string;
  side: "BUY" | "SELL";
  price: Prisma.Decimal | string | null;
  sequence: bigint | string | null;
  status: string;
  quantity: Prisma.Decimal | string;
  filledQuantity: Prisma.Decimal | string;
};
/** Price/time selection lives in RAM. Committed result events update the book. */
export class MemoryOrderBook {
  private orders = new Map<string, Resting>();
  sequence = -1n;
  async sync(prisma: PrismaClient) {
    const latest =
      (await prisma.engineState.findUnique({ where: { id: "spot" } }))
        ?.sequence ?? 0n;
    if (latest === this.sequence) return;
    if (this.sequence >= 0n && latest > this.sequence) {
      const events = await prisma.engineEvent.findMany({
        where: { sequence: { gt: this.sequence, lte: latest } },
        orderBy: { sequence: "asc" },
      });
      if (BigInt(events.length) === latest - this.sequence) {
        for (const event of events)
          for (const order of (event.payload as unknown as EngineResult).orders)
            this.apply(order);
        this.sequence = latest;
        return;
      }
    }
    await prisma.$transaction(
      async (tx) => {
        this.sequence =
          (await tx.engineState.findUnique({ where: { id: "spot" } }))
            ?.sequence ?? 0n;
        this.orders.clear();
        for (const order of await tx.order.findMany({
          where: {
            type: "LIMIT",
            status: { in: ["OPEN", "PARTIALLY_FILLED"] },
          },
        }))
          this.apply(order);
      },
      { isolationLevel: "RepeatableRead" },
    );
  }
  private apply(order: Resting) {
    if (["OPEN", "PARTIALLY_FILLED"].includes(order.status))
      this.orders.set(order.id, order);
    else this.orders.delete(order.id);
  }
  select(order: {
    marketId: string;
    side: "BUY" | "SELL";
    type: "LIMIT" | "MARKET";
    price: Prisma.Decimal | null;
  }) {
    return [...this.orders.values()]
      .filter(
        (maker) =>
          maker.marketId === order.marketId &&
          maker.side !== order.side &&
          (order.type === "MARKET" ||
            (order.side === "BUY"
              ? d(maker.price!).lte(order.price!)
              : d(maker.price!).gte(order.price!))),
      )
      .sort((a, b) => {
        const price = d(a.price!).cmp(b.price!);
        return (
          (order.side === "BUY" ? price : -price) ||
          (BigInt(a.sequence!) < BigInt(b.sequence!) ? -1 : 1)
        );
      })
      .slice(0, 101)
      .map((maker) => maker.id);
  }
  prepare(order: {
    userId: string;
    marketId: string;
    side: "BUY" | "SELL";
    type: "LIMIT" | "MARKET";
    price: Prisma.Decimal | null;
    quantity: Prisma.Decimal;
  }) {
    const makerIds = this.select(order);
    const matches: ExecutionPlan["matches"] = [];
    let remaining = d(order.quantity),
      stop: string | null = null;
    for (const id of makerIds) {
      if (remaining.isZero()) break;
      if (matches.length === 100) {
        stop = "MATCH_LIMIT";
        break;
      }
      const maker = this.orders.get(id)!;
      if (maker.userId === order.userId) {
        stop = "SELF_TRADE_PREVENTED";
        break;
      }
      const available = d(maker.quantity).minus(maker.filledQuantity);
      const quantity = remaining.lt(available) ? remaining : available;
      matches.push({
        makerId: id,
        price: d(maker.price!).toFixed(),
        quantity: quantity.toFixed(),
      });
      remaining = remaining.minus(quantity);
    }
    return { makerIds, matches, remainingQuantity: remaining.toFixed(), stop };
  }
}

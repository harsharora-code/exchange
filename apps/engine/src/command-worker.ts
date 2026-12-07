import type { PrismaClient } from "@repo/db/client";
import { enqueueOrder } from "@repo/redis/orders";
import {
  streamNames,
  readGroup,
  ack,
  quarantine,
  publishOnce,
  type StreamEntry,
} from "@repo/redis/streams";
import { MemoryOrderBook, type ExecutionPlan } from "./order-book";
import { d } from "./money";

export function createMatchingEngine(
  prisma: PrismaClient,
  consumer: string,
  claimIdleMs = 1000,
) {
  const book = new MemoryOrderBook();
  const pending = new Map<string, { ids: Set<string> }>();
  const group = "exchange:matching:v2";
  return {
    book,
    group,
    async tick() {
      const streams = streamNames();
      // Recover the SQL request outbox when API delivery failed or Redis was down.
      for (const command of await prisma.engineCommand.findMany({
        where: { processedAt: null, queuedAt: null },
        orderBy: { id: "asc" },
        take: 100,
        include: { order: { select: { marketId: true } } },
      })) {
        await enqueueOrder(
          command.orderId,
          command.order.marketId,
          command.type,
        );
        await prisma.engineCommand.update({
          where: { id: command.id },
          data: { queuedAt: new Date() },
        });
      }
      for (const entry of await readGroup(
        streams.orders,
        group,
        consumer,
        claimIdleMs,
      )) {
        let message: any;
        try {
          message = JSON.parse(entry.message.payload ?? "null");
          if (
            !message ||
            !["PROCESS_ORDER", "CANCEL_ORDER"].includes(message.type) ||
            !/^[a-f0-9-]{36}$/i.test(message.orderId) ||
            typeof message.marketId !== "string"
          )
            throw new Error();
        } catch {
          await quarantine(
            streams.orders,
            group,
            entry,
            "Invalid order command",
          );
          continue;
        }
        const key = `${message.type === "PROCESS_ORDER" ? "process" : "cancel"}:${message.orderId}`;
        const command = await prisma.engineCommand.findUnique({
          where: { key },
          include: { order: { select: { marketId: true } } },
        });
        if (!command || command.order.marketId !== message.marketId) {
          await quarantine(
            streams.orders,
            group,
            entry,
            "Command does not match SQL request",
          );
          continue;
        }
        if (command.processedAt) {
          await ack(streams.orders, group, [entry.id]);
          continue;
        }
        const item = pending.get(command.id.toString()) ?? {
          ids: new Set<string>(),
        };
        item.ids.add(entry.id);
        pending.set(command.id.toString(), item);
      }
      for (const [id, item] of pending) {
        if (
          (
            await prisma.engineCommand.findUnique({
              where: { id: BigInt(id) },
              select: { processedAt: true },
            })
          )?.processedAt
        ) {
          await ack(streams.orders, group, [...item.ids]);
          pending.delete(id);
        }
      }
      const next = await prisma.engineCommand.findFirst({
        where: { processedAt: null },
        orderBy: { id: "asc" },
        include: { order: true },
      });
      if (!next || !pending.has(next.id.toString())) return false;
      await book.sync(prisma);
      let prepared = next.plan as unknown as ExecutionPlan | null;
      if (!prepared) {
        prepared = {
          version: 1,
          type: "PERSIST_EXECUTION",
          commandId: next.id.toString(),
          expectedSequence: book.sequence.toString(),
          ...(next.type === "PROCESS_ORDER" && next.order.status === "PENDING"
            ? book.prepare(next.order)
            : {
                makerIds: [],
                matches: [],
                remainingQuantity: d(next.order.quantity)
                  .minus(next.order.filledQuantity)
                  .toFixed(),
                stop: null,
              }),
        };
        await prisma.engineCommand.updateMany({
          where: { id: next.id, plannedAt: null },
          data: { plannedAt: new Date(), plan: prepared },
        });
        prepared = (
          await prisma.engineCommand.findUniqueOrThrow({
            where: { id: next.id },
          })
        ).plan as unknown as ExecutionPlan;
      }
      await publishOnce(
        streams.persistence,
        `${prepared.commandId}:${prepared.expectedSequence}`,
        prepared,
      );
      return true;
    },
  };
}

import { Prisma, type PrismaClient } from "@repo/db/client";
import { z } from "zod";
import {
  streamNames,
  readGroup,
  ack,
  quarantine,
  stableJson,
} from "@repo/redis/streams";
import { ENGINE_RESULT_STREAM, publishEngineResult } from "@repo/redis/results";
import { publishMarketMessage } from "@repo/redis/market";
import { readPublicMarketSnapshot } from "@repo/db/market-data";
import { processNextCommand } from "../../engine/src/engine";
import { publishNextResult } from "../../engine/src/results";
import { createResultConsumer } from "../../result-consumer/src/consumer";
import { handleEngineResult } from "../../result-consumer/src/handler";
import { enqueueLocalEmail } from "@repo/jobs/queues";
const number = z
  .string()
  .max(80)
  .regex(/^\d+(?:\.\d+)?$/);
const schema = z
  .object({
    version: z.literal(1),
    type: z.literal("PERSIST_EXECUTION"),
    commandId: z.string().regex(/^[1-9]\d{0,18}$/),
    expectedSequence: z.string().regex(/^(0|[1-9]\d{0,18})$/),
    makerIds: z.array(z.uuid()).max(101),
    matches: z
      .array(
        z
          .object({ makerId: z.uuid(), price: number, quantity: number })
          .strict(),
      )
      .max(100),
    remainingQuantity: number,
    stop: z.enum(["SELF_TRADE_PREVENTED", "MATCH_LIMIT"]).nullable(),
  })
  .strict();

export function createDbWorker(
  prisma: PrismaClient,
  consumer: string,
  options: { claimIdleMs?: number; notifications?: boolean } = {},
) {
  const group = "exchange:db-writer:v1";
  const resultConsumer = createResultConsumer({
    prisma,
    consumer,
    claimIdleMs: options.claimIdleMs ?? 1000,
    handler: async (database, consumerGroup, result) => {
      const applied = await handleEngineResult(database, consumerGroup, result);
      if (options.notifications !== false)
        for (const userId of new Set(
          result.orders
            .filter((order) =>
              result.trades.some(
                (trade) =>
                  trade.makerOrderId === order.id ||
                  trade.takerOrderId === order.id,
              ),
            )
            .map((order) => order.userId),
        ))
          await enqueueLocalEmail({
            key: `trade-${result.eventId}-${userId}`,
            userId,
            subject: `Trade executed · ${result.marketId}`,
            body: `Your ${result.marketId} trade was recorded. See trade history for execution details.`,
          });
      return applied;
    },
  });
  return {
    group,
    async tick() {
      const streams = streamNames();
      let persisted = 0;
      for (const entry of await readGroup(
        streams.persistence,
        group,
        consumer,
        options.claimIdleMs ?? 1000,
      )) {
        const parsed = schema.safeParse(
          (() => {
            try {
              return JSON.parse(entry.message.payload ?? "null");
            } catch {
              return null;
            }
          })(),
        );
        if (!parsed.success) {
          await quarantine(
            streams.persistence,
            group,
            entry,
            "Invalid persistence plan",
          );
          continue;
        }
        const plan = parsed.data;
        const command = await prisma.engineCommand.findUnique({
          where: { id: BigInt(plan.commandId) },
        });
        if (
          !command ||
          !command.plan ||
          stableJson(command.plan) !== stableJson(plan)
        ) {
          await quarantine(
            streams.persistence,
            group,
            entry,
            "Plan differs from the engine command journal",
          );
          continue;
        }
        if (!command.processedAt) {
          try {
            if (!(await processNextCommand(prisma, plan))) continue;
            persisted++;
          } catch (error) {
            if (
              error instanceof Error &&
              error.message === "STALE_EXECUTION_PLAN"
            ) {
              await prisma.engineCommand.update({
                where: { id: command.id },
                data: { plan: Prisma.DbNull, plannedAt: null },
              });
            } else throw error;
          }
        }
        await ack(streams.persistence, group, [entry.id]);
      }
      for (let count = 0; count < 100; count++) {
        const sent = await publishNextResult(prisma, async (result) => {
          const id = await publishEngineResult(result);
          // A distinct durable balance-events stream accompanies the trade stream.
          await publishEngineResult(result, streams.balances);
          // Ephemeral public payload contains only committed public market data.
          await publishMarketMessage(
            await readPublicMarketSnapshot(prisma, {
              marketId: result.marketId,
              interval: "1H",
            }),
          );
          return id;
        });
        if (!sent) break;
      }
      const results = await resultConsumer.poll();
      return { persisted, ...results };
    },
  };
}

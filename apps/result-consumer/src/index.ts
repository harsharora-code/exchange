import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { getPrisma } from "@repo/db/client";
import { closeRedis } from "@repo/redis/client";
import { createResultConsumer, MissingResultHistory } from "./consumer";

const prisma = getPrisma();
let stopping = false;
const consumer = createResultConsumer({
  prisma,
  consumer: `${hostname()}:${process.pid}:${randomUUID()}`,
  shouldStop: () => stopping,
});
let unavailable = false;
process.once("SIGINT", () => {
  stopping = true;
});
process.once("SIGTERM", () => {
  stopping = true;
});

async function main() {
  console.log(
    `Result consumer started: ${consumer.group} on ${consumer.stream}`,
  );
  while (!stopping) {
    try {
      const counts = await consumer.poll();
      unavailable = false;
      if (Object.values(counts).some((count) => count > 0))
        console.log("Result consumer batch", counts);
      if (!counts.handled && !counts.duplicates && !counts.deadLettered)
        await new Promise((resolve) => setTimeout(resolve, 500));
    } catch (error) {
      if (error instanceof MissingResultHistory) throw error;
      if (!unavailable)
        console.warn(
          "Result consumer unavailable; unacknowledged deliveries remain pending for retry.",
        );
      unavailable = true;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}
main()
  .catch((error: unknown) => {
    console.error(
      error instanceof MissingResultHistory
        ? "Result consumer stopped: pending stream history was deleted. Restore/reconcile history before restarting."
        : "Result consumer stopped unexpectedly.",
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeRedis();
    await prisma.$disconnect();
    console.log("Result consumer stopped.");
  });

import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { getPrisma } from "@repo/db/client";
import { closeRedis } from "@repo/redis/client";
import { closeJobQueues } from "@repo/jobs/queues";
import { createDbWorker } from "./worker";
const prisma = getPrisma();
const worker = createDbWorker(
  prisma,
  `${hostname()}:${process.pid}:${randomUUID()}`,
);
let stopping = false;
process.once("SIGINT", () => {
  stopping = true;
});
process.once("SIGTERM", () => {
  stopping = true;
});
console.log(
  "DB worker started: persistence plans → atomic orders/trades/ledger → result streams and public Pub/Sub",
);
try {
  while (!stopping) {
    try {
      await worker.tick();
    } catch (error) {
      console.error(
        "DB worker retrying an unacknowledged batch",
        error instanceof Error ? error.message : error,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
} finally {
  await closeJobQueues();
  await closeRedis();
  await prisma.$disconnect();
  console.log("DB worker stopped.");
}

import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { getPrisma } from "@repo/db/client";
import { closeRedis } from "@repo/redis/client";
import { createMatchingEngine } from "./command-worker";
const prisma = getPrisma();
const engine = createMatchingEngine(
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
  "Matching engine started: Redis Streams → in-memory price/time selection → persistence stream. Start the DB worker to settle.",
);
try {
  while (!stopping) {
    try {
      await engine.tick();
    } catch (error) {
      console.error(
        "Engine retrying an unacknowledged command",
        error instanceof Error ? error.message : error,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
} finally {
  await closeRedis();
  await prisma.$disconnect();
  console.log("Matching engine stopped.");
}

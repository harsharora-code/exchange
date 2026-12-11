import { getPrisma } from "@repo/db/client";
import {
  Worker,
  getJobQueues,
  createJobConnection,
  closeJobQueues,
  type LocalEmailJob,
} from "@repo/jobs/queues";
import { redisKey } from "@repo/redis/streams";
import { publishMarketMessage } from "@repo/redis/market";
import { closeRedis } from "@repo/redis/client";
import { startReferenceMarketFeed } from "./reference-market";
const prisma = getPrisma();
const referenceFeed = startReferenceMarketFeed();
const settings = {
  connection: createJobConnection(true),
  prefix: redisKey("bull"),
};
const email = new Worker(
  "emails",
  async (job) => {
    const data = job.data as LocalEmailJob;
    if (
      !/^[a-f0-9-]{36}$/i.test(data.userId) ||
      !data.key ||
      data.subject.length > 200 ||
      data.body.length > 5000
    )
      throw new Error("Invalid local email");
    await prisma.localEmail.upsert({
      where: { key: data.key },
      update: {},
      create: data,
    });
  },
  { ...settings, concurrency: 2 },
);
const maintenance = new Worker(
  "maintenance",
  async (job) => {
    if (job.name !== "market-clock") throw new Error("Unknown background job");
    await publishMarketMessage({ version: 1, type: "MARKET_CLOCK" });
    await prisma.backgroundRun.upsert({
      where: { id: "market-clock" },
      create: { id: "market-clock", count: 1, lastRunAt: new Date() },
      update: { count: { increment: 1 }, lastRunAt: new Date() },
    });
  },
  settings,
);
for (const worker of [email, maintenance])
  worker.on("error", (error) =>
    console.warn("Background worker retrying", error.message),
  );
await getJobQueues().maintenance.upsertJobScheduler(
  "market-clock",
  { every: 5000 },
  {
    name: "market-clock",
    data: {},
    opts: { removeOnComplete: 100, removeOnFail: 100 },
  },
);
console.log(
  "Background worker started: BullMQ local emails, 5-second market clock, and read-only Kraken reference prices.",
);
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await referenceFeed.close();
  await Promise.all([email.close(), maintenance.close()]);
  await closeJobQueues();
  await closeRedis();
  await prisma.$disconnect();
}
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());

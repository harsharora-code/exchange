import { Queue } from "bullmq";
import IORedis from "ioredis";
export { Worker } from "bullmq";
import { createHash } from "node:crypto";
import { redisKey } from "@repo/redis/streams";
export type LocalEmailJob = {
  key: string;
  userId: string;
  subject: string;
  body: string;
};
export function jobConnection(worker = false) {
  const url = new URL(process.env.REDIS_URL!);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    db: Number(url.pathname.slice(1) || 0),
    username: url.username || undefined,
    password: url.password || undefined,
    ...(url.protocol === "rediss:" ? { tls: {} } : {}),
    maxRetriesPerRequest: worker ? null : 1,
    enableOfflineQueue: worker,
    connectTimeout: 3000,
  };
}
let queues: { emails: Queue; maintenance: Queue } | undefined;
const clients = new Set<IORedis>();
export function createJobConnection(worker = false) {
  const client = new IORedis(jobConnection(worker));
  client.on("error", () =>
    console.warn("Local BullMQ Redis connection unavailable."),
  );
  clients.add(client);
  return client;
}
export function getJobQueues() {
  if (queues) return queues;
  queues = {
    emails: new Queue("emails", {
      connection: createJobConnection(),
      prefix: redisKey("bull"),
    }),
    maintenance: new Queue("maintenance", {
      connection: createJobConnection(),
      prefix: redisKey("bull"),
    }),
  };
  for (const queue of Object.values(queues))
    queue.on("error", () =>
      console.warn("Local background queue unavailable."),
    );
  return queues;
}
export async function enqueueLocalEmail(job: LocalEmailJob) {
  return getJobQueues().emails.add("local-email", job, {
    jobId: createHash("sha256").update(job.key).digest("hex"),
    attempts: 3,
    backoff: { type: "exponential", delay: 250 },
    removeOnComplete: 100,
    removeOnFail: 100,
  });
}
export async function closeJobQueues() {
  if (queues) {
    await Promise.all(Object.values(queues).map((queue) => queue.close()));
    queues = undefined;
  }
  for (const client of clients) client.disconnect();
  clients.clear();
}

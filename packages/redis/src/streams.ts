import { getRedis } from "./client";
export const redisKey = (name: string) =>
  process.env.REDIS_NAMESPACE ? `${process.env.REDIS_NAMESPACE}:${name}` : name;
export const streamNames = () => ({
  orders: redisKey("exchange:orders"),
  persistence: redisKey("exchange:persistence"),
  trades: redisKey("exchange:trades"),
  balances: redisKey("exchange:balances"),
});
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
export async function publishOnce(
  stream: string,
  key: string,
  payload: unknown,
) {
  const json = stableJson(payload);
  return (await getRedis()).eval(
    `
    local previous = redis.call('HGET', KEYS[2], ARGV[1])
    if previous then
      local saved = redis.call('XRANGE', KEYS[1], previous, previous)
      if #saved == 0 then return redis.error_reply('STREAM_HISTORY_MISSING') end
      for i=1,#saved[1][2],2 do
        if saved[1][2][i] == 'payload' and saved[1][2][i+1] == ARGV[2] then return previous end
      end
      return redis.error_reply('STREAM_PAYLOAD_CONFLICT')
    end
    local id=redis.call('XADD',KEYS[1],'*','payload',ARGV[2])
    redis.call('HSET',KEYS[2],ARGV[1],id)
    return id`,
    { keys: [stream, `${stream}:published`], arguments: [key, json] },
  ) as Promise<string>;
}
export async function ensureGroup(stream: string, group: string) {
  try {
    await (
      await getRedis()
    ).xGroupCreate(stream, group, "0", { MKSTREAM: true });
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith("BUSYGROUP"))
      throw error;
  }
}
export type StreamEntry = { id: string; message: Record<string, string> };
export async function readGroup(
  stream: string,
  group: string,
  consumer: string,
  idleMs = 30000,
) {
  const redis = await getRedis();
  await ensureGroup(stream, group);
  const claimed = await redis.xAutoClaim(
    stream,
    group,
    consumer,
    idleMs,
    "0-0",
    { COUNT: 50 },
  );
  if (claimed.deletedMessages.length)
    throw new Error("Pending stream history was deleted");
  const fresh = await redis.xReadGroup(
    group,
    consumer,
    { key: stream, id: ">" },
    { COUNT: 50 },
  );
  return [
    ...claimed.messages.filter(
      (item): item is NonNullable<typeof item> => item !== null,
    ),
    ...(fresh?.flatMap((page) => page.messages) ?? []),
  ];
}
export const ack = async (stream: string, group: string, ids: string[]) =>
  ids.length ? (await getRedis()).xAck(stream, group, ids) : 0;
export async function quarantine(
  stream: string,
  group: string,
  entry: StreamEntry,
  error: string,
) {
  await (
    await getRedis()
  )
    .multi()
    .xAdd(`${stream}:dead`, "*", {
      sourceId: entry.id,
      error: error.slice(0, 300),
      payload: JSON.stringify(entry.message),
    })
    .xAck(stream, group, entry.id)
    .exec();
}

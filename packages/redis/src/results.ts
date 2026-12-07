import { getRedis } from "./client";
import { redisKey } from "./streams";

export const ENGINE_RESULT_STREAM = redisKey("exchange:trades");

export type ResultOrder = {
  id: string;
  userId: string;
  marketId: string;
  side: "BUY" | "SELL";
  type: "LIMIT" | "MARKET";
  status:
    | "PENDING"
    | "OPEN"
    | "PARTIALLY_FILLED"
    | "FILLED"
    | "CANCELLED"
    | "REJECTED";
  quantity: string;
  filledQuantity: string;
  price: string | null;
  sequence: string | null;
  reason: string | null;
};
export type EngineResult = {
  version: 1;
  type: "ENGINE_RESULT";
  eventId: string;
  sequence: string;
  commandId: string;
  commandType: "PROCESS_ORDER" | "CANCEL_ORDER";
  orderId: string;
  userId: string;
  marketId: string;
  idempotencyKey: string;
  processedAt: string;
  orders: ResultOrder[];
  trades: {
    id: string;
    marketId: string;
    makerOrderId: string;
    takerOrderId: string;
    price: string;
    quantity: string;
    createdAt: string;
  }[];
  balances: {
    userId: string;
    asset: string;
    available: string;
    reserved: string;
    version: number;
  }[];
};
export type ResultDelivery = { id: string; result: EngineResult };
export type RawResultEntry = { id: string; message: Record<string, string> };
/** Safe private delivery shape. Counterparty identities/order IDs are excluded. */
export type UserEngineResult = {
  version: 1;
  type: "USER_ENGINE_RESULT";
  eventId: string;
  sequence: string;
  commandType: EngineResult["commandType"];
  marketId: string;
  processedAt: string;
  request: {
    commandId: string;
    orderId: string;
    idempotencyKey: string;
  } | null;
  orders: Omit<ResultOrder, "userId">[];
  trades: {
    id: string;
    marketId: string;
    orderId: string;
    side: "BUY" | "SELL";
    price: string;
    quantity: string;
    createdAt: string;
  }[];
  balances: Omit<EngineResult["balances"][number], "userId">[];
};

// Explicit stream IDs + atomic comparison cover a crash after XADD but before
// SQL marks the outbox row published. Retrying cannot insert a second entry.
const PUBLISH = `
local existing = redis.call('XRANGE', KEYS[1], ARGV[1], ARGV[1])
if #existing > 0 then
  local fields = existing[1][2]
  for i = 1, #fields, 2 do
    if fields[i] == 'payload' and fields[i + 1] == ARGV[2] then return ARGV[1] end
  end
  return redis.error_reply('ENGINE_RESULT_ID_CONFLICT')
end
return redis.call('XADD', KEYS[1], ARGV[1], 'payload', ARGV[2])
`;

/** Called only by the ordered SQL outbox publisher, after settlement commits. */
export async function publishEngineResult(
  result: EngineResult,
  stream = ENGINE_RESULT_STREAM,
): Promise<string> {
  if (!/^[1-9]\d*$/.test(result.sequence))
    throw new Error("Invalid engine sequence");
  const redis = await getRedis();
  const id = `${result.sequence}-0`;
  const reply = await redis
    .withCommandOptions({ timeout: 3000, rejectInFlight: true })
    .eval(PUBLISH, {
      keys: [stream],
      arguments: [id, JSON.stringify(result)],
    });
  if (reply !== id) throw new Error("Unexpected engine result stream ID");
  return id;
}

/** Give each independent service its own group; instances share that group. */
export async function ensureResultGroup(
  group: string,
  stream = ENGINE_RESULT_STREAM,
) {
  const redis = await getRedis();
  try {
    await redis.xGroupCreate(stream, group, "0", { MKSTREAM: true });
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith("BUSYGROUP"))
      throw error;
  }
}

function delivery(message: {
  id: string;
  message: Record<string, string>;
}): ResultDelivery {
  const result = JSON.parse(
    message.message.payload ?? "null",
  ) as EngineResult | null;
  if (
    !result ||
    result.version !== 1 ||
    result.type !== "ENGINE_RESULT" ||
    typeof result.eventId !== "string" ||
    `${result.sequence}-0` !== message.id ||
    !Array.isArray(result.orders) ||
    !Array.isArray(result.trades) ||
    !Array.isArray(result.balances)
  ) {
    throw new Error(
      `Unsupported engine result at ${message.id}; leave it pending for investigation`,
    );
  }
  return { id: message.id, result };
}

/** Nonblocking batch read. Ack only after the consumer's own work commits. */
export async function readEngineResults(
  group: string,
  consumer: string,
  options: { stream?: string; count?: number; pending?: boolean } = {},
): Promise<ResultDelivery[]> {
  return (await readEngineResultEntries(group, consumer, options)).map(
    delivery,
  );
}

/** Raw reads let workers isolate a malformed entry instead of losing the batch. */
export async function readEngineResultEntries(
  group: string,
  consumer: string,
  options: { stream?: string; count?: number; pending?: boolean } = {},
): Promise<RawResultEntry[]> {
  const redis = await getRedis();
  const rows = await redis
    .withCommandOptions({ timeout: 3000, rejectInFlight: true })
    .xReadGroup(
      group,
      consumer,
      {
        key: options.stream ?? ENGINE_RESULT_STREAM,
        id: options.pending ? "0" : ">",
      },
      { COUNT: options.count ?? 100 },
    );
  return rows?.flatMap((row) => row.messages) ?? [];
}

export async function acknowledgeEngineResults(
  group: string,
  ids: string[],
  stream = ENGINE_RESULT_STREAM,
) {
  if (ids.length === 0) return 0;
  return (await getRedis()).xAck(stream, group, ids);
}

/** Recover deliveries held by a crashed consumer; continue with nextId. */
export async function claimEngineResults(
  group: string,
  consumer: string,
  minIdleMs: number,
  start = "0-0",
  stream = ENGINE_RESULT_STREAM,
) {
  const rows = await claimEngineResultEntries(
    group,
    consumer,
    minIdleMs,
    start,
    stream,
  );
  return { nextId: rows.nextId, messages: rows.messages.map(delivery) };
}

export async function claimEngineResultEntries(
  group: string,
  consumer: string,
  minIdleMs: number,
  start = "0-0",
  stream = ENGINE_RESULT_STREAM,
) {
  const redis = await getRedis();
  const rows = await redis
    .withCommandOptions({ timeout: 3000, rejectInFlight: true })
    .xAutoClaim(stream, group, consumer, minIdleMs, start, { COUNT: 100 });
  return {
    nextId: rows.nextId,
    messages: rows.messages.filter((row) => row !== null),
    deletedIds: rows.deletedMessages,
  };
}

const DEAD_LETTER = `
local pending = redis.call('XPENDING', KEYS[1], ARGV[1], ARGV[2], ARGV[2], 1)
if #pending == 0 then return false end
local id = redis.call('XADD', KEYS[2], '*', 'sourceStream', KEYS[1], 'sourceId', ARGV[2], 'group', ARGV[1], 'error', ARGV[3], 'entry', ARGV[4])
redis.call('XACK', KEYS[1], ARGV[1], ARGV[2])
return id
`;

/** Quarantine and acknowledge atomically; a lost reply cannot duplicate it. */
export async function deadLetterEngineResult(
  group: string,
  entry: RawResultEntry,
  reason: string,
  stream = ENGINE_RESULT_STREAM,
  deadStream = `${stream}:dead:${group}`,
) {
  return (await getRedis())
    .withCommandOptions({ timeout: 3000, rejectInFlight: true })
    .eval(DEAD_LETTER, {
      keys: [stream, deadStream],
      arguments: [
        group,
        entry.id,
        reason.slice(0, 500),
        JSON.stringify(entry.message),
      ],
    });
}

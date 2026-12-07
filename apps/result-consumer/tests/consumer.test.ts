import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { config } from "dotenv";
import pg from "pg";
import {
  createDatabaseClient,
  getPrisma,
  type PrismaClient,
} from "@repo/db/client";
import { getRedis, closeRedis } from "@repo/redis/client";
import {
  publishEngineResult,
  ensureResultGroup,
  readEngineResultEntries,
  readEngineResults,
  deadLetterEngineResult,
  type EngineResult,
  type UserEngineResult,
} from "@repo/redis/results";
import { processNextCommand } from "../../engine/src/engine";
import { getUserEngineEvents } from "../../web/server/services/result-service";
import { getAccountSnapshot } from "../../web/server/services/exchange-service";
import { createResultConsumer, MissingResultHistory } from "../src/consumer";
import { handleEngineResult } from "../src/handler";
import { decodeResult, InvalidResult } from "../src/protocol";

config({ path: resolve(import.meta.dirname, "../../../.env"), quiet: true });
const schema = `consumer_test_${randomUUID().replaceAll("-", "")}`;
const keys = new Set<string>();
let prisma: PrismaClient;
let admin: pg.Client;
let redis: Awaited<ReturnType<typeof getRedis>>;
before(async () => {
  const url = new URL(
    process.env.ENGINE_TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? "",
  );
  if (process.env.ENGINE_TEST_REDIS_URL)
    process.env.REDIS_URL = process.env.ENGINE_TEST_REDIS_URL;
  redis = await getRedis();
  assert.ok(
    ["127.0.0.1", "localhost"].includes(
      new URL(process.env.REDIS_URL!).hostname,
    ),
  );
  admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await admin.query(`SET search_path TO "${schema}"`);
  const migrations = resolve(
    import.meta.dirname,
    "../../../packages/db/prisma/migrations",
  );
  for (const entry of (await readdir(migrations, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))) {
    await admin.query(
      await readFile(resolve(migrations, entry.name, "migration.sql"), "utf8"),
    );
  }
  url.searchParams.set("schema", schema);
  process.env.DATABASE_URL = url.toString();
  prisma = createDatabaseClient(url.toString());
});
after(async () => {
  if (redis) for (const key of keys) await redis.del(key);
  await closeRedis();
  if (prisma) await prisma.$disconnect();
  await getPrisma().$disconnect();
  if (admin) {
    if (!/^consumer_test_[a-f0-9]{32}$/.test(schema))
      throw new Error("Unsafe test schema");
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});

async function fixture() {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase();
  const base = `B${suffix}`,
    quote = `Q${suffix}`,
    marketId = `${base}_${quote}`;
  await prisma.asset.createMany({
    data: [
      { code: base, name: base, decimals: 18 },
      { code: quote, name: quote, decimals: 18 },
    ],
  });
  await prisma.market.create({
    data: {
      id: marketId,
      baseAssetCode: base,
      quoteAssetCode: quote,
      priceIncrement: "0.01",
      quantityIncrement: "0.001",
      minOrderValue: 0,
    },
  });
  const buyer = randomUUID(),
    seller = randomUUID();
  for (const userId of [buyer, seller]) {
    await prisma.tradingUser.create({ data: { id: userId } });
    await prisma.balance.createMany({
      data: [
        { userId, assetCode: base, available: "10" },
        { userId, assetCode: quote, available: "1000" },
      ],
    });
  }
  const stream = `axiom:test:consumer:${randomUUID()}`,
    group = `test:${randomUUID()}`;
  const deadStream = `${stream}:dead:${group}`;
  keys.add(stream);
  keys.add(deadStream);
  async function order(userId = buyer, side: "BUY" | "SELL" = "BUY") {
    const order = await prisma.$transaction(async (tx) => {
      const row = await tx.order.create({
        data: {
          userId,
          marketId,
          side,
          type: "LIMIT",
          quantity: "1",
          price: "100",
          idempotencyKey: randomUUID(),
          requestHash: "a".repeat(64),
        },
      });
      await tx.engineCommand.create({
        data: {
          key: `process:${row.id}`,
          type: "PROCESS_ORDER",
          orderId: row.id,
        },
      });
      return row;
    });
    while (await processNextCommand(prisma)) {
      /* engine settlement */
    }
    const command = await prisma.engineCommand.findUniqueOrThrow({
      where: { key: `process:${order.id}` },
    });
    const event = await prisma.engineEvent.findUniqueOrThrow({
      where: { commandId: command.id },
    });
    return { order, result: event.payload as unknown as EngineResult };
  }
  const worker = (name = "worker-1", handler?: typeof handleEngineResult) =>
    createResultConsumer({
      prisma,
      stream,
      group,
      consumer: name,
      claimIdleMs: 0,
      handler,
    });
  async function publish(result: EngineResult) {
    await publishEngineResult(result, stream);
    await redis.expire(stream, 120);
  }
  return {
    base,
    quote,
    marketId,
    buyer,
    seller,
    stream,
    group,
    deadStream,
    order,
    worker,
    publish,
  };
}

test("account snapshots pair current private financial state with the user's delivery cursor", async () => {
  const f = await fixture();
  const maker = await f.order(f.seller, "SELL");
  const taker = await f.order(f.buyer, "BUY");
  const beforeDelivery = await getAccountSnapshot(f.seller);
  assert.equal(beforeDelivery.cursor, "0");
  assert.equal(beforeDelivery.orders[0]!.status, "FILLED");
  await f.publish(maker.result);
  await f.worker().poll();
  const account = await getAccountSnapshot(f.seller);
  const inbox = await getUserEngineEvents(f.seller);
  assert.equal(account.userId, f.seller);
  assert.equal(account.cursor, inbox.nextCursor);
  assert.equal(account.orders.length, 1);
  assert.equal(account.orders[0]!.id, maker.order.id);
  assert.equal(
    account.orders[0]!.status,
    "FILLED",
    "older delivered OPEN events cannot downgrade current state",
  );
  assert.equal(account.fills.length, 1);
  assert.equal(account.fills[0]!.side, "SELL");
  assert.equal(
    account.balances.find((balance) => balance.asset === f.quote)!.available,
    "1100",
  );
  assert.equal(JSON.stringify(account).includes(f.buyer), false);
  assert.equal(JSON.stringify(account).includes(taker.order.id), false);
  const stranger = randomUUID();
  assert.deepEqual(await getAccountSnapshot(stranger), {
    userId: stranger,
    cursor: "0",
    orders: [],
    fills: [],
    balances: [],
  });
});

test("engine to stream to private inbox: maker/taker fan-out, privacy, cursors, and no repeated settlement", async () => {
  const f = await fixture();
  const maker = await f.order(f.seller, "SELL"),
    taker = await f.order(f.buyer, "BUY");
  await f.publish(maker.result);
  await f.publish(taker.result);
  const beforeBalances = await prisma.balance.findMany({
    where: { userId: { in: [f.buyer, f.seller] } },
    orderBy: { id: "asc" },
  });
  const ledgerCount = await prisma.ledgerEntry.count(),
    tradeCount = await prisma.trade.count();
  const outcome = await f.worker().poll();
  assert.equal(outcome.handled, 2);
  assert.equal((await redis.xPending(f.stream, f.group)).pending, 0);
  const buyerPage = await getUserEngineEvents(f.buyer);
  assert.equal(buyerPage.events.length, 1);
  const buyerEvent = buyerPage.events[0]!;
  assert.equal(buyerEvent.orders[0]!.id, taker.order.id);
  assert.equal(buyerEvent.trades[0]!.side, "BUY");
  assert.equal(buyerEvent.trades[0]!.orderId, taker.order.id);
  assert.equal(JSON.stringify(buyerEvent).includes(maker.order.id), false);
  assert.equal(JSON.stringify(buyerEvent).includes(f.seller), false);
  assert.equal(
    buyerEvent.balances.find((balance) => balance.asset === f.quote)!.available,
    "900",
  );
  const sellerFirst = await getUserEngineEvents(f.seller, "0", 1);
  assert.equal(sellerFirst.hasMore, true);
  const sellerNext = await getUserEngineEvents(
    f.seller,
    sellerFirst.nextCursor,
    1,
  );
  assert.equal(sellerNext.events[0]!.request, null);
  assert.equal(sellerNext.events[0]!.trades[0]!.side, "SELL");
  assert.equal(
    JSON.stringify(sellerNext.events).includes(taker.order.id),
    false,
  );
  assert.equal(JSON.stringify(sellerNext.events).includes(f.buyer), false);
  assert.deepEqual((await getUserEngineEvents(randomUUID())).events, []);
  assert.deepEqual(
    (await getUserEngineEvents(f.buyer, buyerPage.nextCursor)).events,
    [],
  );
  assert.deepEqual(
    await prisma.balance.findMany({
      where: { userId: { in: [f.buyer, f.seller] } },
      orderBy: { id: "asc" },
    }),
    beforeBalances,
  );
  assert.equal(await prisma.ledgerEntry.count(), ledgerCount);
  assert.equal(await prisma.trade.count(), tradeCount);
  await ensureResultGroup("independent-websocket", f.stream);
  assert.equal(
    (
      await readEngineResults("independent-websocket", "ws-1", {
        stream: f.stream,
      })
    ).length,
    2,
    "another group still receives acknowledged events",
  );
});

test("crash after SQL commit before XACK is recovered without duplicate private events", async () => {
  const f = await fixture();
  const { result } = await f.order();
  await f.publish(result);
  await ensureResultGroup(f.group, f.stream);
  const [delivery] = await readEngineResultEntries(f.group, "crashed-worker", {
    stream: f.stream,
  });
  assert.ok(delivery);
  assert.equal(
    await handleEngineResult(prisma, f.group, decodeResult(delivery)),
    true,
  );
  assert.equal((await redis.xPending(f.stream, f.group)).pending, 1);
  const recovered = await f.worker("replacement-worker").poll();
  assert.equal(recovered.recovered, 1);
  assert.equal(recovered.duplicates, 1);
  assert.equal((await redis.xPending(f.stream, f.group)).pending, 0);
  assert.equal(
    await prisma.userEngineEvent.count({ where: { userId: f.buyer } }),
    1,
  );
  assert.equal(
    await prisma.resultReceipt.count({ where: { consumerGroup: f.group } }),
    1,
  );
});

test("concurrent duplicate handling creates exactly one receipt and one inbox update", async () => {
  const f = await fixture();
  const { result } = await f.order();
  const outcomes = await Promise.all([
    handleEngineResult(prisma, f.group, result),
    handleEngineResult(prisma, f.group, result),
  ]);
  assert.deepEqual(outcomes.sort(), [false, true]);
  assert.equal(
    await prisma.userEngineEvent.count({ where: { userId: f.buyer } }),
    1,
  );
});

test("malformed entries are quarantined independently; transient handler errors stay pending", async () => {
  const f = await fixture();
  const { result } = await f.order();
  await redis.xAdd(f.stream, "0-1", { payload: "{bad-json" });
  await f.publish(result);
  const failed = await f
    .worker("temporarily-failing", async () => {
      throw new Error("Database temporarily unavailable");
    })
    .poll();
  assert.equal(failed.deadLettered, 1);
  assert.equal(failed.retried, 1);
  assert.equal((await redis.xPending(f.stream, f.group)).pending, 1);
  assert.equal(await redis.xLen(f.deadStream), 1);
  const dead = await redis.xRange(f.deadStream, "-", "+");
  assert.ok(dead);
  assert.equal(dead[0]!.message.sourceId, "0-1");
  await deadLetterEngineResult(
    f.group,
    { id: "0-1", message: { payload: "{bad-json" } },
    "duplicate retry",
    f.stream,
    f.deadStream,
  );
  assert.equal(
    await redis.xLen(f.deadStream),
    1,
    "lost dead-letter reply cannot duplicate quarantine",
  );
  assert.equal((await f.worker("healthy-replacement").poll()).handled, 1);
  assert.equal((await redis.xPending(f.stream, f.group)).pending, 0);
});

test("valid-looking tampered data cannot create another user's inbox or acknowledge as success", async () => {
  const f = await fixture();
  const { result } = await f.order();
  const tampered = structuredClone(result);
  tampered.balances[0]!.available = "123456";
  await f.publish(tampered);
  const outcome = await f.worker().poll();
  assert.equal(outcome.deadLettered, 1);
  assert.equal(
    await prisma.resultReceipt.count({ where: { consumerGroup: f.group } }),
    0,
  );
  assert.equal(
    await prisma.userEngineEvent.count({ where: { userId: f.buyer } }),
    0,
  );
  assert.equal(await redis.xLen(f.deadStream), 1);
});

test("inbox failure rolls back the dedup receipt and leaves delivery pending for retry", async () => {
  const f = await fixture();
  const { result } = await f.order();
  await f.publish(result);
  await admin.query(`CREATE FUNCTION fail_inbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Simulated inbox failure'; END $$;
    CREATE TRIGGER fail_inbox_insert BEFORE INSERT ON "UserEngineEvent" FOR EACH ROW EXECUTE FUNCTION fail_inbox();`);
  try {
    assert.equal((await f.worker().poll()).retried, 1);
    assert.equal(
      await prisma.resultReceipt.count({ where: { consumerGroup: f.group } }),
      0,
    );
    assert.equal((await redis.xPending(f.stream, f.group)).pending, 1);
  } finally {
    await admin.query(
      `DROP TRIGGER fail_inbox_insert ON "UserEngineEvent"; DROP FUNCTION fail_inbox();`,
    );
  }
  assert.equal((await f.worker("recovered").poll()).handled, 1);
  assert.equal((await redis.xPending(f.stream, f.group)).pending, 0);
});

test("a late recovered engine event is still visible after the client's last delivery cursor", async () => {
  const f = await fixture();
  const first = await f.order(),
    second = await f.order();
  await f.publish(first.result);
  await f.publish(second.result);
  const delayed = await f
    .worker("delayed", async (db, group, result) => {
      if (result.sequence === first.result.sequence)
        throw new Error("Temporary handler failure");
      return handleEngineResult(db, group, result);
    })
    .poll();
  assert.equal(delayed.handled, 1);
  assert.equal(delayed.retried, 1);
  const earlyPage = await getUserEngineEvents(f.buyer);
  assert.deepEqual(
    earlyPage.events.map((event) => event.sequence),
    [second.result.sequence],
  );
  await f.worker("recovered").poll();
  const latePage = await getUserEngineEvents(f.buyer, earlyPage.nextCursor);
  assert.deepEqual(
    latePage.events.map((event) => event.sequence),
    [first.result.sequence],
  );
  assert.ok(BigInt(latePage.nextCursor) > BigInt(earlyPage.nextCursor));
});

test("protocol accepts exact exponent decimals and rejects negative or mismatched envelopes", async () => {
  const f = await fixture();
  const { result } = await f.order();
  const fractional = structuredClone(result);
  fractional.balances[0]!.available = "1e-18";
  const entry = {
    id: `${result.sequence}-0`,
    message: { payload: JSON.stringify(fractional) },
  };
  assert.equal(decodeResult(entry).balances[0]!.available, "1e-18");
  fractional.balances[0]!.available = "-1";
  assert.throws(
    () =>
      decodeResult({
        ...entry,
        message: { payload: JSON.stringify(fractional) },
      }),
    InvalidResult,
  );
  assert.throws(() => decodeResult({ ...entry, id: "0-1" }), InvalidResult);
});

test("deleted pending payloads produce a fatal history error rather than silent acknowledgement", async () => {
  const f = await fixture();
  const { result } = await f.order();
  await f.publish(result);
  await ensureResultGroup(f.group, f.stream);
  const [entry] = await readEngineResultEntries(f.group, "crashed", {
    stream: f.stream,
  });
  assert.ok(entry);
  await redis.xDel(f.stream, entry.id);
  await assert.rejects(
    () => f.worker("replacement").poll(),
    MissingResultHistory,
  );
  assert.equal(
    await prisma.resultReceipt.count({ where: { consumerGroup: f.group } }),
    0,
  );
});

test("shutdown finishes the current entry and leaves the rest of the batch recoverable", async () => {
  const f = await fixture();
  const first = await f.order(),
    second = await f.order();
  await f.publish(first.result);
  await f.publish(second.result);
  let stopping = false;
  const worker = createResultConsumer({
    prisma,
    stream: f.stream,
    group: f.group,
    consumer: "stopping-worker",
    claimIdleMs: 0,
    shouldStop: () => stopping,
    handler: async (db, group, result) => {
      const handled = await handleEngineResult(db, group, result);
      stopping = true;
      return handled;
    },
  });
  assert.equal((await worker.poll()).handled, 1);
  assert.equal((await redis.xPending(f.stream, f.group)).pending, 1);
  assert.equal((await f.worker("replacement").poll()).handled, 1);
  assert.equal((await redis.xPending(f.stream, f.group)).pending, 0);
});

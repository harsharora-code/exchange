import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, basename, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "dotenv";
import pg from "pg";
import { WebSocket } from "ws";
import {
  createUser,
  createSession,
  deleteSession,
  closeAuthStore,
  sessionKey,
} from "@repo/auth/store";
import { createDatabaseClient, type PrismaClient } from "@repo/db/client";
import { startDeliveryServer, type DeliveryOptions } from "../src/server";
import { processNextCommand } from "../../engine/src/engine";
import {
  parseMarketQuery,
  readPublicMarketSnapshot,
} from "@repo/db/market-data";
import { handleEngineResult } from "../../result-consumer/src/handler";
import { createResultConsumer } from "../../result-consumer/src/consumer";
import { getRedis, closeRedis } from "@repo/redis/client";
import { publishMarketMessage } from "@repo/redis/market";
import { publishEngineResult, type EngineResult } from "@repo/redis/results";

config({ path: resolve(import.meta.dirname, "../../../.env"), quiet: true });
const origin = "http://localhost:3000";
const schema = `ws_test_${randomUUID().replaceAll("-", "")}`;
process.env.REDIS_NAMESPACE = schema;
const temp = mkdtempSync(join(tmpdir(), "axiom-ws-test-"));
process.env.AUTH_DB_PATH = join(temp, "auth.sqlite");
const servers = new Set<Awaited<ReturnType<typeof startDeliveryServer>>>();
const clients = new Set<WebSocket>();
const redisKeys = new Set<string>();
let admin: pg.Client;
let prisma: PrismaClient;

before(async () => {
  const url = new URL(
    process.env.ENGINE_TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? "",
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
  prisma = createDatabaseClient(url.toString());
});
after(async () => {
  for (const client of clients) client.terminate();
  for (const server of servers) await server.close();
  if (redisKeys.size) {
    const redis = await getRedis();
    for (const key of redisKeys) await redis.del(key);
  }
  await closeRedis();
  const sessionRedis = await getRedis();
  const sessionKeys = await sessionRedis.keys(`${schema}:*`);
  if (sessionKeys.length) await sessionRedis.del(sessionKeys);
  await closeAuthStore();
  if (prisma) await prisma.$disconnect();
  if (admin) {
    if (!/^ws_test_[a-f0-9]{32}$/.test(schema))
      throw new Error("Unsafe test schema");
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
  if (
    dirname(resolve(temp)) !== resolve(tmpdir()) ||
    !basename(temp).startsWith("axiom-ws-test-")
  )
    throw new Error("Unsafe auth fixture path");
  rmSync(temp, { recursive: true, force: true });
});

type Frame = { type: string; cursor?: string; data?: any; [key: string]: any };
async function connect(
  server: { port: number },
  token: string,
  after = "0",
  extra: Record<string, unknown> = {},
  path = `/ws?after=${after}`,
) {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}${path}`, {
    headers: { Cookie: `cex_session=${token}`, Origin: origin },
    ...extra,
  });
  clients.add(ws);
  const frames: Frame[] = [];
  const listeners = new Set<() => void>();
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.once("close", (code, reason) => {
      clients.delete(ws);
      resolve({ code, reason: reason.toString() });
    }),
  );
  ws.on("error", () => {});
  ws.on("message", (raw) => {
    frames.push(JSON.parse(raw.toString()));
    for (const notify of listeners) notify();
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  return {
    ws,
    frames,
    closed,
    ack(cursor: string) {
      ws.send(JSON.stringify({ type: "ACK", cursor }));
    },
    wait(predicate: (frame: Frame) => boolean, timeout = 3000): Promise<Frame> {
      const found = frames.find(predicate);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          listeners.delete(check);
          reject(new Error("Expected WebSocket frame was not delivered"));
        }, timeout);
        const check = () => {
          const frame = frames.find(predicate);
          if (frame) {
            clearTimeout(timer);
            listeners.delete(check);
            resolve(frame);
          }
        };
        listeners.add(check);
        check();
      });
    },
  };
}
function rejected(
  server: { port: number },
  path: string,
  token?: string,
  requestOrigin: string | null = origin,
) {
  return new Promise<number>((resolve, reject) => {
    const client = new WebSocket(`ws://127.0.0.1:${server.port}${path}`, {
      headers: {
        ...(token ? { Cookie: `cex_session=${token}` } : {}),
        ...(requestOrigin ? { Origin: requestOrigin } : {}),
      },
    });
    client.on("error", () => {});
    client.once("unexpected-response", (_request, response) => {
      response.resume();
      client.terminate();
      resolve(response.statusCode!);
    });
    client.once("open", () => {
      client.terminate();
      reject(new Error("Expected upgrade rejection"));
    });
  });
}
async function fixture(overrides: Partial<DeliveryOptions> = {}) {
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
  const people = [];
  for (const label of ["buyer", "seller"]) {
    const user = await createUser(
      `${label}-${randomUUID()}@example.test`,
      "Websocket-test-password-42!",
      label,
    );
    await prisma.tradingUser.create({ data: { id: user.id } });
    await prisma.balance.createMany({
      data: [
        { userId: user.id, assetCode: base, available: "10" },
        { userId: user.id, assetCode: quote, available: "1000" },
      ],
    });
    people.push({ ...user, session: await createSession(user.id) });
  }
  const buyer = people[0]!,
    seller = people[1]!;
  const server = await startDeliveryServer({
    prisma,
    port: 0,
    origins: [origin],
    pollMs: 20,
    heartbeatMs: 1000,
    ...overrides,
  });
  servers.add(server);
  async function command(
    userId = buyer.id,
    side: "BUY" | "SELL" = "BUY",
    price = "100",
    quantity = "1",
  ) {
    const order = await prisma.$transaction(async (tx) => {
      const row = await tx.order.create({
        data: {
          userId,
          marketId,
          side,
          type: "LIMIT",
          quantity,
          price,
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
      /* actual engine */
    }
    const command = await prisma.engineCommand.findUniqueOrThrow({
      where: { key: `process:${order.id}` },
    });
    const result = (
      await prisma.engineEvent.findUniqueOrThrow({
        where: { commandId: command.id },
      })
    ).payload as unknown as EngineResult;
    return { order, result };
  }
  async function emit(userId = buyer.id) {
    const item = await command(userId);
    await handleEngineResult(prisma, `ws-fixture:${suffix}`, item.result);
    const row = await prisma.userEngineEvent.findUniqueOrThrow({
      where: {
        userId_sequence: { userId, sequence: BigInt(item.result.sequence) },
      },
    });
    return { ...item, cursor: row.id.toString() };
  }
  return { server, buyer, seller, base, quote, marketId, command, emit };
}

test("public snapshots are empty without trades, exact when grouped, and contain no private identities", async () => {
  const f = await fixture();
  const query = { marketId: f.marketId, interval: "1H" as const };
  const empty = await readPublicMarketSnapshot(prisma, query);
  assert.equal(empty.tickers[0]!.lastPrice, null);
  assert.equal(empty.tickers[0]!.volumeQuote24h, "0");
  assert.deepEqual(empty.candles, []);
  assert.deepEqual(empty.book, { bids: [], asks: [] });
  await f.command(f.buyer.id, "BUY", "99.12", "1");
  await f.command(f.buyer.id, "BUY", "99.18", "2");
  await f.command(f.seller.id, "SELL", "100.01", "1");
  await f.command(f.seller.id, "SELL", "100.09", "2");
  const grouped = await readPublicMarketSnapshot(prisma, {
    ...query,
    group: "0.1",
  });
  assert.deepEqual(grouped.book, {
    bids: [["99.1", "3", "3"]],
    asks: [["100.1", "3", "3"]],
  });
  const exact = await readPublicMarketSnapshot(prisma, query);
  assert.deepEqual(exact.book!.bids, [
    ["99.18", "2", "2"],
    ["99.12", "1", "3"],
  ]);
  const publicText = JSON.stringify(exact);
  assert.equal(publicText.includes(f.buyer.id), false);
  assert.equal(publicText.includes(f.seller.id), false);
  assert.equal(publicText.includes("orderId"), false);
  assert.equal(publicText.includes("balances"), false);
  await assert.rejects(
    readPublicMarketSnapshot(prisma, { ...query, group: "0.015" }),
    /multiple/,
  );
  const edge = await fixture();
  await prisma.market.update({
    where: { id: edge.marketId },
    data: { priceIncrement: "0.000000000000000001", quantityIncrement: "1" },
  });
  const boundaryOrder = await edge.command(
    edge.buyer.id,
    "BUY",
    "999.999999999999999999",
    "1",
  );
  assert.equal(
    (
      await prisma.order.findUniqueOrThrow({
        where: { id: boundaryOrder.order.id },
      })
    ).status,
    "OPEN",
  );
  const boundary = await readPublicMarketSnapshot(prisma, {
    ...query,
    marketId: edge.marketId,
    group: "1000",
  });
  assert.deepEqual(
    boundary.book!.bids,
    [["0", "1", "1"]],
    "grouping cannot round a bid across a bucket boundary",
  );
});

test("actual fills produce ordered public trades, exact OHLCV candles and rolling 24h statistics", async () => {
  const f = await fixture();
  await f.command(f.seller.id, "SELL", "100");
  await f.command(f.seller.id, "SELL", "101");
  const taker = await f.command(f.buyer.id, "BUY", "102", "2");
  const trades = await prisma.trade.findMany({
    where: { marketId: f.marketId },
    orderBy: { ordinal: "asc" },
  });
  assert.equal(trades.length, 2);
  const timestamp = new Date(
    Math.floor((Date.now() - 60000) / 900000) * 900000 + 1,
  );
  await prisma.trade.updateMany({
    where: { marketId: f.marketId },
    data: { createdAt: timestamp },
  });
  for (const interval of ["15m", "1H", "4H", "1D"] as const) {
    const snapshot = await readPublicMarketSnapshot(prisma, {
      marketId: f.marketId,
      interval,
    });
    assert.equal(snapshot.sequence, taker.result.sequence);
    assert.deepEqual(
      snapshot.trades.map((t) => [t.price, t.side]),
      [
        ["101", "BUY"],
        ["100", "BUY"],
      ],
    );
    assert.equal(snapshot.candles.length, 1);
    const candle = snapshot.candles[0]!;
    assert.deepEqual(
      [
        candle.open,
        candle.high,
        candle.low,
        candle.close,
        candle.volume,
        candle.quoteVolume,
        candle.trades,
      ],
      ["100", "101", "100", "101", "2", "201", "2"],
    );
    assert.equal(snapshot.tickers[0]!.lastPrice, "101");
    assert.equal(snapshot.tickers[0]!.volumeQuote24h, "201");
    assert.equal(Number(snapshot.tickers[0]!.changePercent24h), 1);
    assert.deepEqual(snapshot.book, { bids: [], asks: [] });
    for (const row of trades)
      assert.equal(JSON.stringify(snapshot).includes(row.makerOrderId), false);
  }
  await prisma.trade.update({
    where: { id: trades[0]!.id },
    data: { createdAt: new Date(Date.now() - 25 * 3600000) },
  });
  const rolling = await readPublicMarketSnapshot(prisma, {
    marketId: f.marketId,
    interval: "1H",
  });
  assert.equal(rolling.tickers[0]!.volumeQuote24h, "101");
  assert.equal(rolling.tickers[0]!.high24h, "101");
  assert.equal(rolling.tickers[0]!.low24h, "101");
  assert.equal(rolling.tickers[0]!.tradeCount24h, "1");
  assert.equal(Number(rolling.tickers[0]!.changePercent24h), 1);
});

test("guest public sockets update after engine commands and reconnect with a full snapshot", async () => {
  const f = await fixture({ marketPollMs: 20 });
  const path = `/market-data?marketId=${f.marketId}&interval=15m`;
  const guest = await connect(f.server, "", "0", {}, path);
  const initial = await guest.wait((frame) => frame.type === "MARKET_SNAPSHOT");
  assert.equal(initial.marketId, f.marketId);
  const otherGuest = await connect(f.server, "", "0", {}, path);
  await otherGuest.wait((frame) => frame.type === "MARKET_SNAPSHOT");
  const maker = await f.command(f.seller.id, "SELL");
  const resting = await guest.wait(
    (frame) => frame.sequence === maker.result.sequence,
  );
  assert.deepEqual(resting.book.asks, [["100", "1", "1"]]);
  const shared = await otherGuest.wait(
    (frame) => frame.sequence === maker.result.sequence,
  );
  assert.equal(
    shared.asOf,
    resting.asOf,
    "viewers share the same coherent public snapshot",
  );
  await prisma.engineCommand.create({
    data: {
      key: `cancel:${maker.order.id}`,
      type: "CANCEL_ORDER",
      orderId: maker.order.id,
    },
  });
  while (await processNextCommand(prisma)) {
    /* actual engine cancellation */
  }
  const cancelledSequence = (
    await prisma.engineState.findUniqueOrThrow({ where: { id: "spot" } })
  ).sequence.toString();
  assert.deepEqual(
    (await guest.wait((frame) => frame.sequence === cancelledSequence)).book
      .asks,
    [],
  );
  await f.command(f.seller.id, "SELL");
  const taker = await f.command();
  const filled = await guest.wait(
    (frame) => frame.sequence === taker.result.sequence,
  );
  assert.equal(filled.trades.length, 1);
  assert.equal(filled.candles[0].close, "100");
  assert.equal(JSON.stringify(filled).includes(f.buyer.id), false);
  otherGuest.ws.close();
  await otherGuest.closed;
  guest.ws.close();
  await guest.closed;
  const resumed = await connect(f.server, "", "0", {}, path);
  assert.equal(
    (await resumed.wait((frame) => frame.type === "MARKET_SNAPSHOT")).sequence,
    taker.result.sequence,
  );
  resumed.ws.send(JSON.stringify({ type: "SUBSCRIBE", userId: f.buyer.id }));
  assert.equal((await resumed.closed).code, 1008);
  assert.equal(
    await rejected(f.server, path, undefined, "https://foreign.example"),
    403,
  );
  for (const invalid of [
    "?userId=forged",
    "?interval=1m",
    `?marketId=${f.marketId}&group=0`,
    `?marketId=${f.marketId}&marketId=BTC_USDC`,
  ])
    assert.equal(await rejected(f.server, `/market-data${invalid}`), 400);
  for (const invalid of [
    "marketId=BTC_USDC&interval=constructor",
    "marketId=BTC_USDC&group=Infinity",
    "marketId=BTC_USDC&token=secret",
  ])
    assert.throws(() => parseMarketQuery(new URLSearchParams(invalid)));
});

test("JSON subscriptions switch public markets, refresh through Pub/Sub and unsubscribe", async () => {
  const f = await fixture();
  const other = await fixture();
  const guest = await connect(f.server, "", "0", {}, "/market-data");
  await guest.wait((frame) => frame.type === "MARKET_SNAPSHOT");
  guest.ws.send(
    JSON.stringify({
      type: "SUBSCRIBE",
      marketId: f.marketId,
      interval: "15m",
      group: "0.1",
    }),
  );
  await guest.wait(
    (frame) => frame.type === "SUBSCRIBED" && frame.marketId === f.marketId,
  );
  const initial = await guest.wait(
    (frame) =>
      frame.type === "MARKET_SNAPSHOT" && frame.marketId === f.marketId,
  );
  assert.equal(initial.interval, "15m");
  assert.equal(initial.group, "0.1");
  const maker = await f.command(f.seller.id, "SELL", "100.01");
  await publishMarketMessage({
    version: 1,
    type: "MARKET_SNAPSHOT",
    marketId: f.marketId,
  });
  const update = await guest.wait(
    (frame) =>
      frame.type === "MARKET_SNAPSHOT" &&
      frame.marketId === f.marketId &&
      frame.sequence === maker.result.sequence,
  );
  assert.deepEqual(update.book.asks, [["100.1", "1", "1"]]);

  guest.ws.send(
    JSON.stringify({ type: "SUBSCRIBE", marketId: other.marketId }),
  );
  await guest.wait(
    (frame) =>
      frame.type === "MARKET_SNAPSHOT" && frame.marketId === other.marketId,
  );
  const switchedAt = guest.frames.length;
  const next = await f.command(f.seller.id, "SELL", "101");
  await publishMarketMessage({ version: 1, type: "MARKET_CLOCK" });
  await guest.wait(
    (frame) =>
      frame.type === "MARKET_SNAPSHOT" &&
      frame.marketId === other.marketId &&
      frame.sequence === next.result.sequence,
  );
  assert.equal(
    guest.frames
      .slice(switchedAt)
      .some((frame) => frame.marketId === f.marketId),
    false,
  );

  guest.ws.send(JSON.stringify({ type: "UNSUBSCRIBE" }));
  await guest.wait((frame) => frame.type === "UNSUBSCRIBED");
  const unsubscribedAt = guest.frames.length;
  await f.command(f.seller.id, "SELL", "102");
  await publishMarketMessage({ version: 1, type: "MARKET_CLOCK" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(guest.frames.length, unsubscribedAt);
  // The connection remains usable after unsubscribe.
  guest.ws.send(
    JSON.stringify({ type: "SUBSCRIBE", marketId: f.marketId, interval: "4H" }),
  );
  await guest.wait(
    (frame) =>
      frame.type === "MARKET_SNAPSHOT" &&
      frame.marketId === f.marketId &&
      frame.interval === "4H",
  );
});

test("one authenticated socket supports market subscriptions and private acknowledged results", async () => {
  const f = await fixture();
  const client = await connect(f.server, f.buyer.session.token);
  await client.wait((frame) => frame.type === "CAUGHT_UP");
  client.ws.send(JSON.stringify({ type: "SUBSCRIBE", marketId: f.marketId }));
  await client.wait(
    (frame) =>
      frame.type === "MARKET_SNAPSHOT" && frame.marketId === f.marketId,
  );
  const event = await f.emit();
  await publishMarketMessage({
    version: 1,
    type: "MARKET_SNAPSHOT",
    marketId: f.marketId,
  });
  const delivered = await client.wait(
    (frame) => frame.type === "EVENT" && frame.cursor === event.cursor,
  );
  assert.equal(delivered.data.orders[0].id, event.order.id);
  client.ack(event.cursor);
  await client.wait(
    (frame) =>
      frame.type === "MARKET_SNAPSHOT" &&
      frame.sequence === event.result.sequence,
  );
  assert.equal(client.ws.readyState, WebSocket.OPEN);
  client.ws.send(JSON.stringify({ type: "UNSUBSCRIBE" }));
  await client.wait((frame) => frame.type === "UNSUBSCRIBED");
  const after = await f.emit();
  await client.wait(
    (frame) => frame.type === "EVENT" && frame.cursor === after.cursor,
  );
  client.ack(after.cursor);
  await deleteSession(f.buyer.session.token);
  assert.equal((await client.closed).code, 4401);
});

test("subscription messages reject forged identity, invalid parameters and malformed frames", async () => {
  const f = await fixture();
  for (const message of [
    { type: "SUBSCRIBE", marketId: f.marketId, userId: f.seller.id },
    { type: "SUBSCRIBE", marketId: f.marketId, interval: "1m" },
    { type: "SUBSCRIBE", marketId: f.marketId, group: 1 },
    { type: "SUBSCRIBE", marketId: f.marketId, group: "0" },
    { type: "SUBSCRIBE", marketId: "UNKNOWN_USDC" },
    { type: "UNSUBSCRIBE", userId: f.buyer.id },
    null,
    [],
  ]) {
    const guest = await connect(f.server, "", "0", {}, "/market-data");
    guest.ws.send(JSON.stringify(message));
    assert.equal((await guest.closed).code, 1008);
  }
  const binary = await connect(f.server, "", "0", {}, "/market-data");
  binary.ws.send(Buffer.from("{}"));
  assert.equal((await binary.closed).code, 1008);
  const malformed = await connect(f.server, "", "0", {}, "/market-data");
  malformed.ws.send("{");
  assert.equal((await malformed.closed).code, 1008);
});

test("upgrade requires an allowed Origin, valid session, strict path and cursor", async () => {
  const f = await fixture();
  assert.equal(await rejected(f.server, "/ws"), 401);
  assert.equal(await rejected(f.server, "/ws", "a".repeat(64)), 401);
  assert.equal(
    await rejected(
      f.server,
      "/ws",
      f.buyer.session.token,
      "https://foreign.example",
    ),
    403,
  );
  assert.equal(
    await rejected(f.server, "/ws", f.buyer.session.token, null),
    403,
  );
  for (const path of [
    "/ws?userId=forged",
    "/ws?token=secret",
    "/ws?after=-1",
    "/ws?after=1.5",
    "/ws?after=0&after=1",
  ])
    assert.equal(await rejected(f.server, path, f.buyer.session.token), 400);
  assert.equal(await rejected(f.server, "/other", f.buyer.session.token), 404);
});

test("live delivery is private to the authenticated user, not a supplied subscription ID", async () => {
  const f = await fixture();
  const a = await connect(f.server, f.buyer.session.token),
    b = await connect(f.server, f.seller.session.token);
  await a.wait((frame) => frame.type === "CAUGHT_UP");
  await b.wait((frame) => frame.type === "CAUGHT_UP");
  const ownA = await f.emit(f.buyer.id),
    ownB = await f.emit(f.seller.id);
  const eventA = await a.wait(
    (frame) => frame.cursor === ownA.cursor && frame.type === "EVENT",
  );
  const eventB = await b.wait(
    (frame) => frame.cursor === ownB.cursor && frame.type === "EVENT",
  );
  assert.equal(eventA.data.orders[0].id, ownA.order.id);
  assert.equal(eventB.data.orders[0].id, ownB.order.id);
  assert.equal(
    a.frames.some(
      (frame) => frame.type === "EVENT" && frame.cursor === ownB.cursor,
    ),
    false,
  );
  assert.equal(
    b.frames.some(
      (frame) => frame.type === "EVENT" && frame.cursor === ownA.cursor,
    ),
    false,
  );
  a.ws.send(JSON.stringify({ type: "SUBSCRIBE", userId: f.seller.id }));
  assert.equal((await a.closed).code, 1008);
  assert.equal(
    await rejected(f.server, `/ws?after=${ownB.cursor}`, f.buyer.session.token),
    400,
  );
});

test("bounded ACK window pauses delivery, cumulative ACK resumes it, reconnect replays after the cursor", async () => {
  const f = await fixture({ windowSize: 2 });
  const first = await f.emit(),
    second = await f.emit(),
    third = await f.emit();
  const client = await connect(f.server, f.buyer.session.token);
  await client.wait(
    (frame) => frame.type === "EVENT" && frame.cursor === second.cursor,
  );
  assert.deepEqual(
    client.frames
      .filter((frame) => frame.type === "EVENT")
      .map((frame) => frame.cursor),
    [first.cursor, second.cursor],
  );
  client.ack(second.cursor);
  await client.wait(
    (frame) => frame.type === "EVENT" && frame.cursor === third.cursor,
  );
  client.ack(third.cursor);
  client.ack(third.cursor);
  const resumed = await connect(f.server, f.buyer.session.token, second.cursor);
  await resumed.wait((frame) => frame.type === "CAUGHT_UP");
  assert.deepEqual(
    resumed.frames
      .filter((frame) => frame.type === "EVENT")
      .map((frame) => frame.cursor),
    [third.cursor],
  );
  const current = await connect(f.server, f.buyer.session.token, third.cursor);
  await current.wait((frame) => frame.type === "CAUGHT_UP");
  assert.equal(
    current.frames.filter((frame) => frame.type === "EVENT").length,
    0,
  );
});

test("disconnect before acknowledgement safely replays the same event", async () => {
  const f = await fixture();
  const event = await f.emit();
  const first = await connect(f.server, f.buyer.session.token);
  const delivered = await first.wait((frame) => frame.type === "EVENT");
  first.ws.terminate();
  await first.closed;
  const next = await connect(f.server, f.buyer.session.token);
  const replay = await next.wait((frame) => frame.type === "EVENT");
  assert.equal(replay.cursor, event.cursor);
  assert.deepEqual(replay, delivered);
});

test("forged ACKs and oversized messages close without advancing delivery", async () => {
  const f = await fixture();
  const client = await connect(f.server, f.buyer.session.token);
  await client.wait((frame) => frame.type === "READY");
  client.ack("999999");
  assert.equal((await client.closed).code, 1008);
  const oversized = await connect(f.server, f.buyer.session.token);
  oversized.ws.send("x".repeat(2048));
  assert.equal((await oversized.closed).code, 1009);
});

test("logout and expiry close existing connections", async () => {
  const f = await fixture();
  const client = await connect(f.server, f.buyer.session.token);
  await client.wait((frame) => frame.type === "READY");
  await deleteSession(f.buyer.session.token);
  assert.equal((await client.closed).code, 4401);
  const expired = await connect(f.server, f.seller.session.token);
  await (await getRedis()).pExpire(sessionKey(f.seller.session.token), 1);
  assert.equal((await expired.closed).code, 4401);
});

test("unresponsive clients fail heartbeat and per-user connection limits are enforced", async () => {
  const f = await fixture({ heartbeatMs: 30, maxPerUser: 1 });
  const first = await connect(f.server, f.buyer.session.token);
  assert.equal(await rejected(f.server, "/ws", f.buyer.session.token), 429);
  const dead = await connect(f.server, f.seller.session.token, "0", {
    autoPong: false,
  });
  assert.equal((await dead.closed).code, 1006);
  assert.equal(first.ws.readyState, WebSocket.OPEN);
});

test("real engine to Redis to consumer to WebSocket delivers maker and taker updates", async () => {
  const f = await fixture();
  const a = await connect(f.server, f.buyer.session.token),
    b = await connect(f.server, f.seller.session.token);
  const redis = await getRedis();
  assert.ok(
    ["127.0.0.1", "localhost"].includes(
      new URL(process.env.REDIS_URL!).hostname,
    ),
  );
  const stream = `axiom:test:ws:${randomUUID()}`,
    group = `test:${randomUUID()}`;
  redisKeys.add(stream);
  redisKeys.add(`${stream}:dead:${group}`);
  const worker = createResultConsumer({
    prisma,
    stream,
    group,
    consumer: "ws-test-consumer",
    claimIdleMs: 0,
  });
  const maker = await f.command(f.seller.id, "SELL");
  await publishEngineResult(maker.result, stream);
  await redis.expire(stream, 120);
  await worker.poll();
  const taker = await f.command(f.buyer.id, "BUY");
  await publishEngineResult(taker.result, stream);
  await worker.poll();
  const buyer = await a.wait(
    (frame) =>
      frame.type === "EVENT" && frame.data.eventId === taker.result.eventId,
  );
  const seller = await b.wait(
    (frame) =>
      frame.type === "EVENT" && frame.data.eventId === taker.result.eventId,
  );
  assert.equal(buyer.data.orders[0].status, "FILLED");
  assert.equal(buyer.data.trades[0].side, "BUY");
  assert.equal(seller.data.trades[0].side, "SELL");
  assert.equal(JSON.stringify(buyer.data).includes(maker.order.id), false);
  assert.equal(JSON.stringify(seller.data).includes(taker.order.id), false);
  assert.equal((await redis.xPending(stream, group)).pending, 0);
});

test("graceful shutdown closes connected clients", async () => {
  const f = await fixture();
  const client = await connect(f.server, f.buyer.session.token);
  await f.server.close();
  servers.delete(f.server);
  assert.equal((await client.closed).code, 1001);
});

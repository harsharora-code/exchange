import { after, before, test } from "node:test";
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
import * as api from "../../web/server/services/exchange-service";
import { processNextCommand } from "../src/engine";
import { d, type Money } from "../src/money";
import { publishNextResult } from "../src/results";
import { closeRedis, getRedis } from "@repo/redis/client";
import { publishEngineResult, type EngineResult } from "@repo/redis/results";
import {
  claimDemoFunds,
  getDemoFundingStatus,
  DEMO_AMOUNTS,
  DEMO_ISSUER_ID,
} from "../../web/server/services/demo-funding-service";

config({ path: resolve(import.meta.dirname, "../../../.env"), quiet: true });
const testRedisUrl = process.env.ENGINE_TEST_REDIS_URL ?? process.env.REDIS_URL;
const schema = `engine_test_${randomUUID().replaceAll("-", "")}`;
let prisma: PrismaClient;
let admin: pg.Client;
before(async () => {
  const url = new URL(
    process.env.ENGINE_TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? "",
  );
  // Only a new, random schema is created/dropped. Existing exchange data is untouched.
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
  // Exercise SQL recovery without sending test notifications to the real queue.
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  prisma = createDatabaseClient(url.toString());
});
after(async () => {
  if (prisma) await prisma.$disconnect();
  await getPrisma().$disconnect();
  if (admin) {
    if (!/^engine_test_[a-f0-9]{32}$/.test(schema))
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
      { code: base, name: "Test base", decimals: 18 },
      { code: quote, name: "Test quote", decimals: 18 },
    ],
  });
  await prisma.market.create({
    data: {
      id: marketId,
      baseAssetCode: base,
      quoteAssetCode: quote,
      priceIncrement: "0.01",
      quantityIncrement: "0.001",
      minOrderValue: "1",
    },
  });
  const opening = new Map<string, Money>();
  async function user(baseAmount = "0", quoteAmount = "0") {
    const id = randomUUID();
    await prisma.tradingUser.create({ data: { id } });
    for (const [assetCode, available] of [
      [base, baseAmount],
      [quote, quoteAmount],
    ] as const) {
      const row = await prisma.balance.create({
        data: { userId: id, assetCode, available },
      });
      opening.set(row.id, d(available));
    }
    return id;
  }
  async function order(
    userId: string,
    side: "BUY" | "SELL",
    quantity: string,
    price: string | null = "100",
    postOnly = false,
  ) {
    return prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          userId,
          marketId,
          side,
          quantity,
          price,
          type: price === null ? "MARKET" : "LIMIT",
          postOnly,
          idempotencyKey: randomUUID(),
          requestHash: "a".repeat(64),
        },
      });
      await tx.engineCommand.create({
        data: {
          key: `process:${order.id}`,
          type: "PROCESS_ORDER",
          orderId: order.id,
        },
      });
      return order;
    });
  }
  async function cancel(orderId: string) {
    await prisma.engineCommand.upsert({
      where: { key: `cancel:${orderId}` },
      update: {},
      create: { key: `cancel:${orderId}`, orderId, type: "CANCEL_ORDER" },
    });
    await drain();
  }
  const saved = (id: string) =>
    prisma.order.findUniqueOrThrow({ where: { id } });
  const funds = (userId: string, assetCode: string) =>
    prisma.balance.findUniqueOrThrow({
      where: { userId_assetCode: { userId, assetCode } },
    });
  async function audit() {
    const rows = await prisma.balance.findMany({
      where: { assetCode: { in: [base, quote] } },
      include: { ledgerEntries: true, reservations: true },
    });
    for (const row of rows) {
      let available = d(opening.get(row.id) ?? 0),
        reserved = d(0),
        held = d(0);
      for (const entry of row.ledgerEntries) {
        if (entry.bucket === "AVAILABLE")
          available = available.plus(entry.amount);
        else reserved = reserved.plus(entry.amount);
      }
      for (const reservation of row.reservations)
        held = held.plus(reservation.remainingAmount);
      assert.equal(
        row.available.toString(),
        available.toString(),
        "available equals opening snapshot plus ledger",
      );
      assert.equal(
        row.reserved.toString(),
        reserved.toString(),
        "reserved equals ledger",
      );
      assert.equal(
        row.reserved.toString(),
        held.toString(),
        "reserved equals sum of order holds",
      );
      assert.ok(!available.isNegative() && !reserved.isNegative());
    }
    const transactions = await prisma.ledgerTransaction.findMany({
      include: { entries: { include: { balance: true } } },
    });
    for (const transaction of transactions) {
      const sums = new Map<string, Money>();
      for (const entry of transaction.entries)
        sums.set(
          entry.balance.assetCode,
          d(sums.get(entry.balance.assetCode) ?? 0).plus(entry.amount),
        );
      assert.ok(
        [...sums.values()].every((sum) => sum.isZero()),
        `zero-sum transaction ${transaction.key}`,
      );
    }
  }
  return { base, quote, marketId, user, order, cancel, saved, funds, audit };
}
async function drain() {
  while (await processNextCommand(prisma)) {
    /* durable queue */
  }
}

test("best price, then FIFO; cumulative partial fills and immediate price improvement", async () => {
  const f = await fixture();
  const a = await f.user("1"),
    b = await f.user("1"),
    c = await f.user("1"),
    buyer = await f.user("0", "1000");
  const first = await f.order(a, "SELL", "1", "100");
  const second = await f.order(b, "SELL", "1", "100");
  const cheapest = await f.order(c, "SELL", "1", "99");
  await drain();
  const incoming = await f.order(buyer, "BUY", "2.5", "110");
  await drain();
  // Ledger entry IDs also provide a strict durable execution order within a transaction.
  const executions = await prisma.ledgerTransaction.findMany({
    where: { trade: { takerOrderId: incoming.id } },
    include: { trade: true, entries: { orderBy: { id: "asc" }, take: 1 } },
  });
  executions.sort((a, b) => Number(a.entries[0]!.id - b.entries[0]!.id));
  assert.deepEqual(
    executions.map((row) => row.trade!.makerOrderId),
    [cheapest.id, first.id, second.id],
  );
  assert.equal((await f.saved(second.id)).filledQuantity.toString(), "0.5");
  assert.equal((await f.saved(second.id)).status, "PARTIALLY_FILLED");
  assert.equal((await f.saved(incoming.id)).status, "FILLED");
  assert.equal((await f.funds(buyer, f.quote)).available.toString(), "751");
  assert.equal((await f.funds(buyer, f.quote)).reserved.toString(), "0");
  const finish = await f.order(buyer, "BUY", "0.5", "100");
  await drain();
  assert.equal((await f.saved(second.id)).filledQuantity.toString(), "1");
  assert.equal((await f.saved(finish.id)).status, "FILLED");
  await f.audit();
});

test("cancel releases only this order's remaining reservation", async () => {
  const f = await fixture();
  const seller = await f.user("1"),
    buyer = await f.user("0", "1000");
  await f.order(seller, "SELL", "1", "100");
  await drain();
  const first = await f.order(buyer, "BUY", "2", "110");
  const other = await f.order(buyer, "BUY", "1", "50");
  await drain();
  assert.equal((await f.funds(buyer, f.quote)).reserved.toString(), "160");
  await f.cancel(first.id);
  await f.cancel(first.id);
  assert.equal((await f.saved(first.id)).status, "CANCELLED");
  assert.equal((await f.saved(first.id)).filledQuantity.toString(), "1");
  assert.equal((await f.funds(buyer, f.quote)).reserved.toString(), "50");
  assert.equal((await f.saved(other.id)).status, "OPEN");
  await f.audit();
});

test("market orders are IOC and reject missing liquidity or insufficient funds", async () => {
  const f = await fixture();
  const seller = await f.user("5"),
    buyer = await f.user("0", "1000"),
    poor = await f.user("0", "1");
  const empty = await f.order(buyer, "BUY", "1", null);
  await drain();
  assert.equal((await f.saved(empty.id)).reason, "NO_LIQUIDITY");
  await f.order(seller, "SELL", "1", "100");
  await drain();
  const insufficient = await f.order(poor, "BUY", "1", null);
  await drain();
  assert.equal((await f.saved(insufficient.id)).reason, "INSUFFICIENT_FUNDS");
  const buy = await f.order(buyer, "BUY", "2", null);
  await drain();
  assert.equal((await f.saved(buy.id)).status, "CANCELLED");
  assert.equal((await f.saved(buy.id)).filledQuantity.toString(), "1");
  assert.equal((await f.funds(buyer, f.quote)).available.toString(), "900");
  await f.order(buyer, "BUY", "1", "90");
  await drain();
  const sell = await f.order(seller, "SELL", "2", null);
  await drain();
  assert.equal((await f.saved(sell.id)).status, "CANCELLED");
  assert.equal((await f.funds(seller, f.base)).reserved.toString(), "0");
  assert.equal((await f.funds(seller, f.quote)).available.toString(), "190");
  await f.audit();
});

test("non-crossing post-only orders rest; sell takers execute at the resting bid price", async () => {
  const f = await fixture();
  const buyer = await f.user("0", "1000"),
    seller = await f.user("2");
  const bid = await f.order(buyer, "BUY", "2", "110", true);
  await drain();
  assert.equal((await f.saved(bid.id)).status, "OPEN");
  const sell = await f.order(seller, "SELL", "1", "100");
  await drain();
  assert.equal((await f.funds(seller, f.quote)).available.toString(), "110");
  assert.equal((await f.funds(buyer, f.quote)).reserved.toString(), "110");
  assert.equal(
    (
      await prisma.trade.findFirstOrThrow({ where: { takerOrderId: sell.id } })
    ).price.toString(),
    "110",
  );
  await f.audit();
});

test("post-only, increments, min notional, inactive markets and funds checks", async () => {
  const f = await fixture();
  const seller = await f.user("5"),
    buyer = await f.user("0", "1000");
  await f.order(seller, "SELL", "1", "100");
  await drain();
  for (const [quantity, price, postOnly, reason] of [
    ["1", "100", true, "POST_ONLY_WOULD_TAKE"],
    ["0.0001", "100", false, "INVALID_QUANTITY"],
    ["1", "100.001", false, "INVALID_PRICE"],
    ["0.001", "100", false, "BELOW_MIN_ORDER_VALUE"],
    ["100", "100", false, "INSUFFICIENT_FUNDS"],
  ] as const) {
    const order = await f.order(buyer, "BUY", quantity, price, postOnly);
    await drain();
    assert.equal((await f.saved(order.id)).reason, reason);
    assert.equal(
      await prisma.reservation.count({ where: { orderId: order.id } }),
      0,
    );
  }
  await prisma.market.update({
    where: { id: f.marketId },
    data: { active: false },
  });
  const inactive = await f.order(buyer, "BUY", "1", "100");
  await drain();
  assert.equal((await f.saved(inactive.id)).reason, "MARKET_INACTIVE");
  await f.audit();
});

test("self trade cancels incoming remainder without changing the user's resting order", async () => {
  const f = await fixture();
  const self = await f.user("2", "1000"),
    other = await f.user("1");
  await f.order(other, "SELL", "1", "99");
  const own = await f.order(self, "SELL", "1", "100");
  await drain();
  const incoming = await f.order(self, "BUY", "2", "110");
  await drain();
  assert.equal((await f.saved(incoming.id)).reason, "SELF_TRADE_PREVENTED");
  assert.equal((await f.saved(incoming.id)).filledQuantity.toString(), "1");
  assert.equal((await f.saved(own.id)).status, "OPEN");
  assert.equal((await f.funds(self, f.quote)).reserved.toString(), "0");
  const next = await f.order(self, "BUY", "1", "100");
  await drain();
  assert.equal((await f.saved(next.id)).status, "REJECTED");
  await f.audit();
});

test("duplicate commands, concurrent workers and restart cannot double settle or overspend", async () => {
  const f = await fixture();
  const seller = await f.user("2"),
    buyer = await f.user("0", "100");
  await f.order(seller, "SELL", "2", "100");
  await drain();
  const first = await f.order(buyer, "BUY", "1", "100");
  const second = await f.order(buyer, "BUY", "1", "100");
  await Promise.all([
    processNextCommand(prisma),
    processNextCommand(prisma),
    processNextCommand(prisma),
  ]);
  assert.equal((await f.saved(first.id)).status, "FILLED");
  assert.equal((await f.saved(second.id)).reason, "INSUFFICIENT_FUNDS");
  await prisma.engineCommand.create({
    data: {
      key: `duplicate:${randomUUID()}`,
      type: "PROCESS_ORDER",
      orderId: first.id,
    },
  });
  await drain();
  await drain();
  assert.equal(
    await prisma.trade.count({ where: { takerOrderId: first.id } }),
    1,
  );
  await f.audit();
});

test("unexpected failure rolls back balances, fills, ledger and command acknowledgement together", async () => {
  const f = await fixture();
  const seller = await f.user("1"),
    buyer = await f.user("0", "1000");
  const maker = await f.order(seller, "SELL", "1", "100");
  await drain();
  // Simulate corrupt reservation state to force a failure after taker reservation.
  await prisma.reservation.update({
    where: { orderId: maker.id },
    data: { remainingAmount: 0 },
  });
  const taker = await f.order(buyer, "BUY", "1", "100");
  await assert.rejects(
    () => processNextCommand(prisma),
    /reservation exhausted/,
  );
  assert.equal((await f.saved(taker.id)).status, "PENDING");
  assert.equal((await f.funds(buyer, f.quote)).available.toString(), "1000");
  assert.equal(
    await prisma.reservation.count({ where: { orderId: taker.id } }),
    0,
  );
  assert.equal(
    await prisma.trade.count({ where: { takerOrderId: taker.id } }),
    0,
  );
  const failedCommand = await prisma.engineCommand.findUniqueOrThrow({
    where: { key: `process:${taker.id}` },
  });
  assert.equal(
    await prisma.engineEvent.count({ where: { commandId: failedCommand.id } }),
    0,
  );
  assert.equal(
    (
      await prisma.engineCommand.findUniqueOrThrow({
        where: { key: `process:${taker.id}` },
      })
    ).processedAt,
    null,
  );
  await prisma.reservation.update({
    where: { orderId: maker.id },
    data: { remainingAmount: 1 },
  });
  await drain();
  assert.equal((await f.saved(taker.id)).status, "FILLED");
  await f.audit();
});

test("decimal arithmetic preserves fractional fills and values beyond JS safe integers", async () => {
  const f = await fixture();
  const seller = await f.user("0.003"),
    buyer = await f.user("0", "9007199254740993.123456789012345678");
  await prisma.market.update({
    where: { id: f.marketId },
    data: { minOrderValue: 0, priceIncrement: "0.000000000000001" },
  });
  await f.order(seller, "SELL", "0.003", "0.123456789012345");
  await drain();
  const buy = await f.order(buyer, "BUY", "0.003", "0.123456789012345");
  await drain();
  assert.equal((await f.saved(buy.id)).status, "FILLED");
  assert.equal(
    (await f.funds(buyer, f.quote)).available.toString(),
    "9007199254740993.123086418645308643",
  );
  await f.audit();
});

test("storage limits reject an uncreditable trade before reserving or changing its maker", async () => {
  const f = await fixture();
  const seller = await f.user("1", "99999999999999999950"),
    buyer = await f.user("0", "1000");
  const maker = await f.order(seller, "SELL", "1", "100");
  await drain();
  const taker = await f.order(buyer, "BUY", "1", "100");
  await drain();
  assert.equal((await f.saved(taker.id)).reason, "BALANCE_LIMIT");
  assert.equal((await f.saved(maker.id)).status, "OPEN");
  assert.equal(
    await prisma.reservation.count({ where: { orderId: taker.id } }),
    0,
  );
  await f.audit();
});

test("match bound cancels the incoming remainder without leaving a crossed book", async () => {
  const f = await fixture();
  const seller = await f.user("101"),
    buyer = await f.user("0", "20000");
  for (let index = 0; index < 101; index++)
    await f.order(seller, "SELL", "1", "100");
  await drain();
  const taker = await f.order(buyer, "BUY", "101", "100");
  await drain();
  assert.equal((await f.saved(taker.id)).reason, "MATCH_LIMIT");
  assert.equal((await f.saved(taker.id)).status, "CANCELLED");
  assert.equal((await f.saved(taker.id)).filledQuantity.toString(), "100");
  assert.equal((await f.funds(buyer, f.quote)).reserved.toString(), "0");
  assert.equal(
    await prisma.order.count({
      where: { marketId: f.marketId, status: "OPEN" },
    }),
    1,
  );
  await f.audit();
});

test("result snapshots include makers, exact fills and balances, and remain immutable", async () => {
  const f = await fixture();
  const seller = await f.user("2"),
    buyer = await f.user("0", "1000");
  const maker = await f.order(seller, "SELL", "2", "100");
  await drain();
  const makerCommand = await prisma.engineCommand.findUniqueOrThrow({
    where: { key: `process:${maker.id}` },
  });
  const original = await prisma.engineEvent.findUniqueOrThrow({
    where: { commandId: makerCommand.id },
  });
  const taker = await f.order(buyer, "BUY", "1", "110");
  await drain();
  const command = await prisma.engineCommand.findUniqueOrThrow({
    where: { key: `process:${taker.id}` },
  });
  const row = await prisma.engineEvent.findUniqueOrThrow({
    where: { commandId: command.id },
  });
  const result = row.payload as unknown as EngineResult;
  assert.equal(result.eventId, `engine:${command.id}`);
  assert.equal(result.sequence, row.sequence.toString());
  assert.equal(result.processedAt, command.processedAt!.toISOString());
  assert.equal(result.idempotencyKey, taker.idempotencyKey);
  assert.equal(
    result.orders.find((order) => order.id === maker.id)!.status,
    "PARTIALLY_FILLED",
  );
  assert.equal(
    result.orders.find((order) => order.id === taker.id)!.status,
    "FILLED",
  );
  assert.equal(result.trades.length, 1);
  assert.equal(result.trades[0]!.price, "100");
  assert.equal(result.trades[0]!.quantity, "1");
  assert.equal(
    result.balances.find(
      (balance) => balance.userId === buyer && balance.asset === f.quote,
    )!.available,
    "900",
  );
  assert.equal(
    (original.payload as unknown as EngineResult).orders[0]!.status,
    "OPEN",
  );
  assert.deepEqual(
    (
      await prisma.engineEvent.findUniqueOrThrow({
        where: { commandId: makerCommand.id },
      })
    ).payload,
    original.payload,
  );
  await f.cancel(maker.id);
  const cancellation = await prisma.engineCommand.findUniqueOrThrow({
    where: { key: `cancel:${maker.id}` },
  });
  const cancelled = (
    await prisma.engineEvent.findUniqueOrThrow({
      where: { commandId: cancellation.id },
    })
  ).payload as unknown as EngineResult;
  assert.equal(cancelled.commandType, "CANCEL_ORDER");
  assert.equal(cancelled.orders[0]!.status, "CANCELLED");
  assert.deepEqual(cancelled.trades, []);
  assert.equal(
    cancelled.balances.find(
      (balance) => balance.userId === seller && balance.asset === f.base,
    )!.reserved,
    "0",
  );
  // Terminal command retries get a result, without repeating earlier fills.
  const duplicate = await prisma.engineCommand.create({
    data: {
      key: `duplicate:${randomUUID()}`,
      type: "PROCESS_ORDER",
      orderId: taker.id,
    },
  });
  await drain();
  const duplicateResult = (
    await prisma.engineEvent.findUniqueOrThrow({
      where: { commandId: duplicate.id },
    })
  ).payload as unknown as EngineResult;
  assert.deepEqual(duplicateResult.trades, []);
  await f.audit();
});

test("API persists durable jobs without Redis; reads, ownership, cancellation and idempotency work", async () => {
  const f = await fixture();
  const buyer = await f.user("0", "1000"),
    seller = await f.user("3"),
    stranger = await f.user();
  const request = {
    marketId: f.marketId,
    side: "SELL" as const,
    type: "LIMIT" as const,
    quantity: "2",
    price: "100",
    postOnly: false,
    idempotencyKey: randomUUID(),
  };
  const sell = await api.createOrder(seller, request);
  const retry = await api.createOrder(seller, {
    ...request,
    quantity: "2.000",
    price: "100.00",
  });
  assert.equal(retry.id, sell.id);
  assert.equal(
    await prisma.engineCommand.count({ where: { orderId: sell.id } }),
    1,
  );
  await assert.rejects(
    () => api.createOrder(seller, { ...request, quantity: "3" }),
    /different order/,
  );
  await drain(); // no Redis delivery was needed
  const buy = await api.createOrder(buyer, {
    ...request,
    side: "BUY",
    quantity: "1",
    price: "110",
    idempotencyKey: randomUUID(),
  });
  await drain();
  assert.equal((await api.getOrder(buyer, buy.id))!.status, "FILLED");
  assert.equal(await api.getOrder(stranger, buy.id), null);
  assert.equal(await api.getOrder(buyer, "example-order"), null);
  await assert.rejects(() => api.cancelOrder(stranger, sell.id), /not found/);
  assert.equal((await api.getFills(buyer))[0]!.side, "BUY");
  assert.equal((await api.getFills(seller))[0]!.side, "SELL");
  assert.equal((await api.getOrders(seller)).length, 1);
  assert.equal(
    (await api.getBalances(buyer)).find((row) => row.asset === f.quote)!
      .available,
    "900",
  );
  assert.deepEqual((await api.getDepth(f.marketId)).asks, [["100", "1"]]);
  await api.cancelOrder(seller, sell.id);
  await api.cancelOrder(seller, sell.id);
  await drain();
  assert.equal((await api.getOrder(seller, sell.id))!.status, "CANCELLED");
  assert.deepEqual((await api.getDepth(f.marketId)).asks, []);
  await f.audit();
});

async function seedDemoAssets() {
  for (const [code, decimals] of [
    ["USDC", 6],
    ["BTC", 8],
    ["ETH", 18],
    ["SOL", 9],
  ] as const) {
    await prisma.asset.upsert({
      where: { code },
      update: {},
      create: { code, name: code, decimals },
    });
  }
  await prisma.market.upsert({
    where: { id: "BTC_USDC" },
    update: {},
    create: {
      id: "BTC_USDC",
      baseAssetCode: "BTC",
      quoteAssetCode: "USDC",
      priceIncrement: "0.01",
      quantityIncrement: "0.000001",
      minOrderValue: "5",
    },
  });
}

test("demo funding is opt-in and cannot credit a system account", async () => {
  const previous = process.env.DEMO_FUNDING_ENABLED;
  try {
    process.env.DEMO_FUNDING_ENABLED = "false";
    const userId = randomUUID();
    assert.deepEqual(await getDemoFundingStatus(userId), {
      enabled: false,
      claimed: false,
      amounts: [],
    });
    await assert.rejects(
      () => claimDemoFunds(userId),
      (error: unknown) => (error as { status: number }).status === 403,
    );
    assert.equal(
      await prisma.tradingUser.findUnique({ where: { id: userId } }),
      null,
    );
    process.env.DEMO_FUNDING_ENABLED = "true";
    await assert.rejects(
      () => claimDemoFunds(DEMO_ISSUER_ID),
      /customer accounts only/,
    );
  } finally {
    process.env.DEMO_FUNDING_ENABLED = previous;
  }
});

test("concurrent demo claims fund exactly once and retries preserve reserved funds", async () => {
  const previous = process.env.DEMO_FUNDING_ENABLED;
  process.env.DEMO_FUNDING_ENABLED = "true";
  try {
    await seedDemoAssets();
    const userId = randomUUID();
    assert.equal((await getDemoFundingStatus(userId)).claimed, false);
    const claims = await Promise.all(
      Array.from({ length: 6 }, () => claimDemoFunds(userId)),
    );
    assert.equal(claims.filter((claim) => !claim.alreadyClaimed).length, 1);
    assert.equal(new Set(claims.map((claim) => claim.transactionId)).size, 1);
    const transaction = await prisma.ledgerTransaction.findUniqueOrThrow({
      where: { key: `demo-funding:v1:${userId}` },
      include: { entries: true },
    });
    assert.equal(transaction.kind, "FUNDING");
    assert.equal(transaction.entries.length, 8);
    for (const { asset, amount } of DEMO_AMOUNTS) {
      const customer = await prisma.balance.findUniqueOrThrow({
        where: { userId_assetCode: { userId, assetCode: asset } },
      });
      const issuer = await prisma.balance.findUniqueOrThrow({
        where: {
          userId_assetCode: { userId: DEMO_ISSUER_ID, assetCode: asset },
        },
      });
      assert.equal(customer.available.toString(), amount);
      assert.equal(customer.reserved.toString(), "0");
      assert.equal(customer.version, 1);
      assert.equal(issuer.userKind, "SYSTEM");
      assert.equal(issuer.available.toString(), d(amount).negated().toString());
    }
    const order = await api.createOrder(userId, {
      marketId: "BTC_USDC",
      side: "BUY",
      type: "LIMIT",
      quantity: "0.01",
      price: "90000",
      postOnly: true,
      idempotencyKey: randomUUID(),
    });
    await drain();
    const beforeRetry = await api.getBalances(userId);
    assert.equal(
      beforeRetry.find((row) => row.asset === "USDC")!.reserved,
      "900",
    );
    assert.equal((await claimDemoFunds(userId)).alreadyClaimed, true);
    assert.deepEqual(await api.getBalances(userId), beforeRetry);
    await api.cancelOrder(userId, order.id);
    await drain();
    assert.equal(
      (await api.getBalances(userId)).find((row) => row.asset === "USDC")!
        .available,
      "10000",
    );
    assert.equal(
      (await getDemoFundingStatus(userId)).transactionId,
      transaction.id,
    );
  } finally {
    process.env.DEMO_FUNDING_ENABLED = previous;
  }
});

test("demo-funded accounts can match and their balances reconcile from a zero opening ledger", async () => {
  const previous = process.env.DEMO_FUNDING_ENABLED;
  process.env.DEMO_FUNDING_ENABLED = "true";
  try {
    const buyer = randomUUID(),
      seller = randomUUID();
    await claimDemoFunds(buyer);
    await claimDemoFunds(seller);
    const request = {
      marketId: "BTC_USDC",
      type: "LIMIT" as const,
      quantity: "0.01",
      price: "90000",
      postOnly: false,
    };
    const sell = await api.createOrder(seller, {
      ...request,
      side: "SELL",
      idempotencyKey: randomUUID(),
    });
    await drain();
    const buy = await api.createOrder(buyer, {
      ...request,
      side: "BUY",
      idempotencyKey: randomUUID(),
    });
    await drain();
    assert.equal((await api.getOrder(buyer, buy.id))!.status, "FILLED");
    assert.equal((await api.getOrder(seller, sell.id))!.status, "FILLED");
    assert.equal(
      (await api.getBalances(buyer)).find((row) => row.asset === "BTC")!
        .available,
      "0.11",
    );
    assert.equal(
      (await api.getBalances(buyer)).find((row) => row.asset === "USDC")!
        .available,
      "9100",
    );
    assert.equal(
      (await api.getBalances(seller)).find((row) => row.asset === "USDC")!
        .available,
      "10900",
    );
    const rows = await prisma.balance.findMany({
      where: { assetCode: { in: DEMO_AMOUNTS.map((row) => row.asset) } },
      include: { ledgerEntries: true },
    });
    const totals = new Map<string, Money>();
    for (const row of rows) {
      let available = d(0),
        reserved = d(0);
      for (const entry of row.ledgerEntries) {
        if (entry.bucket === "AVAILABLE")
          available = available.plus(entry.amount);
        else reserved = reserved.plus(entry.amount);
      }
      assert.equal(row.available.toString(), available.toString());
      assert.equal(row.reserved.toString(), reserved.toString());
      totals.set(
        row.assetCode,
        d(totals.get(row.assetCode) ?? 0)
          .plus(available)
          .plus(reserved),
      );
    }
    assert.ok(
      [...totals.values()].every((total) => total.isZero()),
      "customer assets and issuance contra accounts balance per asset",
    );
    const resultCommand = await prisma.engineCommand.findUniqueOrThrow({
      where: { key: `process:${buy.id}` },
    });
    assert.equal(
      (
        (
          await prisma.engineEvent.findUniqueOrThrow({
            where: { commandId: resultCommand.id },
          })
        ).payload as unknown as EngineResult
      ).trades.length,
      1,
    );
  } finally {
    process.env.DEMO_FUNDING_ENABLED = previous;
  }
});

test("unavailable assets and balance limits roll back the whole grant; customers cannot claim system privileges", async () => {
  const previous = process.env.DEMO_FUNDING_ENABLED;
  process.env.DEMO_FUNDING_ENABLED = "true";
  try {
    const unavailableUser = randomUUID();
    await prisma.asset.update({
      where: { code: "ETH" },
      data: { active: false },
    });
    try {
      await assert.rejects(
        () => claimDemoFunds(unavailableUser),
        /temporarily unavailable/,
      );
    } finally {
      await prisma.asset.update({
        where: { code: "ETH" },
        data: { active: true },
      });
    }
    assert.equal(
      await prisma.tradingUser.findUnique({ where: { id: unavailableUser } }),
      null,
    );
    const userId = randomUUID();
    await prisma.tradingUser.create({ data: { id: userId } });
    const row = await prisma.balance.create({
      data: { userId, assetCode: "USDC", available: "99999999999999999999" },
    });
    const issuerBefore = await prisma.balance.findUniqueOrThrow({
      where: {
        userId_assetCode: { userId: DEMO_ISSUER_ID, assetCode: "USDC" },
      },
    });
    await assert.rejects(() => claimDemoFunds(userId), /balance limit/);
    assert.equal(await prisma.balance.count({ where: { userId } }), 1);
    assert.equal(
      await prisma.ledgerTransaction.findUnique({
        where: { key: `demo-funding:v1:${userId}` },
      }),
      null,
    );
    assert.equal(
      (
        await prisma.balance.findUniqueOrThrow({
          where: { id: issuerBefore.id },
        })
      ).available.toString(),
      issuerBefore.available.toString(),
    );
    await assert.rejects(() =>
      prisma.balance.update({ where: { id: row.id }, data: { available: -1 } }),
    );
    await assert.rejects(() =>
      prisma.balance.update({
        where: { id: row.id },
        data: { userKind: "SYSTEM" },
      }),
    );
    assert.equal(
      (
        await prisma.balance.findUniqueOrThrow({ where: { id: row.id } })
      ).available.toString(),
      "99999999999999999999",
    );
  } finally {
    process.env.DEMO_FUNDING_ENABLED = previous;
  }
});

test("outbox recovers Redis failure and a crash after XADD, with ordered publication across workers", async () => {
  assert.ok(testRedisUrl, "Configure local Redis for outbox integration tests");
  assert.ok(
    ["127.0.0.1", "localhost"].includes(new URL(testRedisUrl).hostname),
    "Use local Redis for integration tests",
  );
  await closeRedis();
  const unavailableUrl = process.env.REDIS_URL;
  process.env.REDIS_URL = testRedisUrl;
  const redis = await getRedis();
  const stream = `axiom:test:outbox:${randomUUID()}`;
  const pending = await prisma.engineEvent.findMany({
    where: { publishedAt: null },
    orderBy: { sequence: "asc" },
  });
  assert.ok(pending.length > 0);
  const first = pending[0]!;
  const publish = (result: EngineResult) => publishEngineResult(result, stream);
  try {
    await assert.rejects(
      () =>
        publishNextResult(prisma, async () => {
          throw new Error("Redis offline");
        }),
      /Redis offline/,
    );
    assert.equal(
      (
        await prisma.engineEvent.findUniqueOrThrow({
          where: { sequence: first.sequence },
        })
      ).publishedAt,
      null,
    );
    await assert.rejects(
      () =>
        publishNextResult(prisma, async (result) => {
          await publish(result);
          throw new Error("Crash before SQL acknowledgement");
        }),
      /Crash before SQL acknowledgement/,
    );
    await redis.expire(stream, 60);
    assert.equal(await redis.xLen(stream), 1);
    assert.equal(
      (
        await prisma.engineEvent.findUniqueOrThrow({
          where: { sequence: first.sequence },
        })
      ).publishedAt,
      null,
    );
    await Promise.all([
      publishNextResult(prisma, publish),
      publishNextResult(prisma, publish),
    ]);
    while (await publishNextResult(prisma, publish)) {
      /* drain recovered outbox */
    }
    const entries = await redis.xRange(stream, "-", "+");
    assert.ok(entries, "Published result stream must exist");
    assert.equal(
      entries.length,
      pending.length,
      "the accepted but unacknowledged event was not duplicated",
    );
    assert.deepEqual(
      entries.map((entry) => entry.id),
      pending.map((event) => `${event.sequence}-0`),
    );
    assert.deepEqual(JSON.parse(entries[0]!.message.payload!), first.payload);
    assert.equal(
      await prisma.engineEvent.count({ where: { publishedAt: null } }),
      0,
    );
    const commands = await prisma.engineCommand.count({
      where: { processedAt: { not: null } },
    });
    assert.equal(
      await prisma.engineEvent.count(),
      commands,
      "every committed command has one durable result",
    );
  } finally {
    await redis.del(stream);
    await closeRedis();
    process.env.REDIS_URL = unavailableUrl;
  }
});

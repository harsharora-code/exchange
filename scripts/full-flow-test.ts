import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  mkdir,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, dirname, basename } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import pg from "pg";
import { WebSocket } from "ws";
import { config } from "dotenv";
import { createDatabaseClient } from "../packages/db/src/client";
import { getRedis, closeRedis } from "../packages/redis/src/client";
config({ path: resolve(import.meta.dirname, "../.env"), quiet: true });
const root = resolve(import.meta.dirname, "..");
const schema = `flow_test_${randomUUID().replaceAll("-", "")}`;
const namespace = `axiom-test-${randomUUID()}`;
const base = "http://127.0.0.1:3100",
  wsBase = "ws://127.0.0.1:3101";
const temp = await mkdtemp(join(tmpdir(), "axiom-full-flow-"));
const url = new URL(process.env.DATABASE_URL!);
for (const target of [url, new URL(process.env.REDIS_URL!)])
  assert.ok(
    ["localhost", "127.0.0.1"].includes(target.hostname),
    "Full-flow tests require local services",
  );
const admin = new pg.Client({ connectionString: url.toString() });
await admin.connect();
await admin.query(`CREATE SCHEMA "${schema}"`);
await admin.query(`SET search_path TO "${schema}"`);
url.searchParams.set("schema", schema);
const prisma = createDatabaseClient(url.toString());
const redis = await getRedis();
const key = (name: string) => `${namespace}:${name}`;
const env = {
  ...process.env,
  DATABASE_URL: url.toString(),
  REDIS_NAMESPACE: namespace,
  AUTH_DB_PATH: join(temp, "auth.sqlite"),
  APP_ORIGIN: base,
  DEMO_FUNDING_ENABLED: "true",
  WEBSOCKET_HOST: "127.0.0.1",
  WEBSOCKET_PORT: "3101",
  NODE_ENV: "production",
};
type Managed = {
  child: ChildProcess;
  name: string;
  logs: string[];
  closed: Promise<number | null>;
};
const processes = new Set<Managed>(),
  sockets = new Set<WebSocket>();
const report: { name: string; status: string; milliseconds: number }[] = [];
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function step(name: string, work: () => Promise<void>) {
  const start = Date.now();
  try {
    await work();
    report.push({ name, status: "passed", milliseconds: Date.now() - start });
    console.log(`PASS ${name}`);
  } catch (error) {
    report.push({ name, status: "failed", milliseconds: Date.now() - start });
    throw error;
  }
}
function start(name: string, path: string, args: string[] = []) {
  const child = spawn(
    "node",
    path === "web"
      ? [
          resolve(root, "apps/web/node_modules/next/dist/bin/next"),
          "start",
          "--hostname",
          "127.0.0.1",
          "--port",
          "3100",
        ]
      : ["--import", "tsx", path, ...args],
    {
      cwd: path === "web" ? resolve(root, "apps/web") : root,
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const logs: string[] = [];
  for (const output of [child.stdout, child.stderr])
    output?.on("data", (chunk) => {
      logs.push(String(chunk));
      if (logs.length > 100) logs.shift();
    });
  const managed = {
    name,
    child,
    logs,
    closed: new Promise<number | null>((done) => {
      child.once("exit", done);
      child.once("error", () => done(-1));
    }),
  };
  processes.add(managed);
  return managed;
}
async function stop(process: Managed) {
  if (process.child.exitCode === null) {
    process.child.kill("SIGINT");
    await Promise.race([process.closed, delay(4000)]);
    if (process.child.exitCode === null) {
      process.child.kill("SIGKILL");
      await process.closed;
    }
  }
  processes.delete(process);
}
async function until<T>(
  work: () => Promise<T>,
  predicate: (value: T) => boolean,
  description: string,
  timeout = 15000,
): Promise<T> {
  const end = Date.now() + timeout;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const value = await work();
      if (predicate(value)) return value;
      last = value;
    } catch (error) {
      last = error;
    }
    await delay(75);
  }
  throw new Error(
    `Timed out: ${description}; last=${JSON.stringify(last, (_key, value) => (typeof value === "bigint" ? value.toString() : value))}`,
  );
}
async function request(
  path: string,
  options: { method?: string; body?: unknown; cookie?: string } = {},
) {
  const response = await fetch(`${base}${path}`, {
    method: options.method ?? "GET",
    headers: {
      Origin: base,
      ...(options.cookie ? { Cookie: options.cookie } : {}),
      ...(options.body !== undefined
        ? { "Content-Type": "application/json" }
        : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const body = await response.json();
  return {
    status: response.status,
    body,
    cookie: response.headers.get("set-cookie")?.split(";")[0],
  };
}
async function connect(path: string, cookie?: string) {
  const socket = new WebSocket(`${wsBase}${path}`, {
    headers: { Origin: base, ...(cookie ? { Cookie: cookie } : {}) },
  });
  sockets.add(socket);
  const frames: any[] = [];
  const watchers = new Set<() => void>();
  socket.on("error", () => {});
  socket.on("message", (raw) => {
    frames.push(JSON.parse(raw.toString()));
    for (const watcher of watchers) watcher();
  });
  const closed = new Promise<number>((done) =>
    socket.once("close", (code) => {
      sockets.delete(socket);
      done(code);
    }),
  );
  await new Promise<void>((done, reject) => {
    socket.once("open", done);
    socket.once("error", reject);
  });
  return {
    socket,
    frames,
    closed,
    wait(predicate: (frame: any) => boolean): Promise<any> {
      const found = frames.find(predicate);
      if (found) return Promise.resolve(found);
      return new Promise((done, reject) => {
        const timer = setTimeout(() => {
          watchers.delete(check);
          reject(new Error(`WebSocket frame timed out: ${path}`));
        }, 15000);
        const check = () => {
          const found = frames.find(predicate);
          if (found) {
            clearTimeout(timer);
            watchers.delete(check);
            done(found);
          }
        };
        watchers.add(check);
        check();
      });
    },
  };
}
let failed: unknown, engine: Managed, dbWorker: Managed, websocket: Managed;
let buyer: { id: string; cookie: string },
  seller: { id: string; cookie: string };
let publicFeed: Awaited<ReturnType<typeof connect>>,
  privateBuyer: Awaited<ReturnType<typeof connect>>,
  privateSeller: Awaited<ReturnType<typeof connect>>;
const allOrders: { id: string; cookie: string }[] = [];
async function order(
  cookie: string,
  side: "BUY" | "SELL",
  price: string | undefined,
  quantity: string,
  extra: Record<string, unknown> = {},
) {
  const response = await request("/api/exchange/order", {
    method: "POST",
    cookie,
    body: {
      marketId: "ETH_USDC",
      side,
      type: price ? "LIMIT" : "MARKET",
      quantity,
      ...(price ? { price } : {}),
      postOnly: false,
      idempotencyKey: randomUUID(),
      ...extra,
    },
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  allOrders.push({ id: response.body.data.id, cookie });
  return response.body.data;
}
async function status(id: string, cookie: string, wanted: string) {
  return (
    await until(
      () => request(`/api/exchange/order/${id}`, { cookie }),
      (value) => value.body.data?.status === wanted,
      `order ${wanted}`,
    )
  ).body.data;
}
async function cancel(id: string, cookie: string) {
  assert.equal(
    (await request(`/api/exchange/order/${id}`, { method: "DELETE", cookie }))
      .status,
    202,
  );
  await status(id, cookie, "CANCELLED");
}
async function account(cookie: string) {
  const response = await request("/api/exchange/account", { cookie });
  assert.equal(response.status, 200);
  return response.body.data;
}
try {
  await step("isolated migrations and seeded markets", async () => {
    const migrations = resolve(root, "packages/db/prisma/migrations");
    for (const entry of (await readdir(migrations, { withFileTypes: true }))
      .filter((item) => item.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name)))
      await admin.query(
        await readFile(
          resolve(migrations, entry.name, "migration.sql"),
          "utf8",
        ),
      );
    const seed = start("seed", "packages/db/prisma/seed.ts");
    assert.equal(await seed.closed, 0, seed.logs.join(""));
    processes.delete(seed);
  });
  await step(
    "web, in-memory engine, WebSocket and BullMQ worker start",
    async () => {
      for (const port of [3100, 3101]) {
        const net = await import("node:net");
        await new Promise<void>((done, reject) => {
          const server = net.createServer();
          server.once("error", () =>
            reject(
              new Error(
                `Port ${port} is already in use; tests will not stop your process`,
              ),
            ),
          );
          server.listen(port, "127.0.0.1", () => server.close(() => done()));
        });
      }
      start("web", "web");
      engine = start("engine", "apps/engine/src/index.ts");
      websocket = start("websocket", "apps/websocket/src/index.ts");
      start("background", "apps/background-worker/src/index.ts");
      await until(
        () => fetch(`${base}/api/market-data`),
        (response) => response.ok,
        "HTTP readiness",
      );
      await until(
        () => fetch("http://127.0.0.1:3101/health"),
        (response) => response.ok,
        "WebSocket readiness",
      );
    },
  );
  await step(
    "signup, Redis session TTL and isolated local email jobs",
    async () => {
      for (const role of ["buyer", "seller"]) {
        const response = await request("/api/auth/signup", {
          method: "POST",
          body: {
            email: `${role}-${randomUUID()}@example.test`,
            password: "Full-flow-test-password-42!",
            name: `Test ${role}`,
          },
        });
        assert.equal(response.status, 201, JSON.stringify(response.body));
        const person = { id: response.body.user.id, cookie: response.cookie! };
        if (role === "buyer") buyer = person;
        else seller = person;
        const token = person.cookie.split("=")[1]!;
        const sessionKey = key(
          `session:${createHash("sha256").update(token).digest("hex")}`,
        );
        assert.equal(
          JSON.parse((await redis.get(sessionKey))!).userId,
          person.id,
        );
        assert.ok((await redis.pTTL(sessionKey)) > 0);
      }
      assert.equal((await request("/api/exchange/account")).status, 401);
    },
  );
  await step("demo funding is fixed, balanced and idempotent", async () => {
    for (const person of [buyer, seller]) {
      const funded = await request("/api/exchange/demo-funding", {
        method: "POST",
        cookie: person.cookie,
        body: {},
      });
      assert.equal(funded.status, 201);
      assert.equal(
        (
          await request("/api/exchange/demo-funding", {
            method: "POST",
            cookie: person.cookie,
            body: {},
          })
        ).status,
        200,
      );
    }
    assert.equal(
      (
        await request("/api/exchange/demo-funding", {
          method: "POST",
          cookie: buyer.cookie,
          body: { amount: "999999" },
        })
      ).status,
      400,
    );
  });
  await step(
    "guest public stream and private cookie-bound sockets connect",
    async () => {
      publicFeed = await connect("/market-data?marketId=ETH_USDC&interval=15m");
      await publicFeed.wait((frame) => frame.type === "MARKET_SNAPSHOT");
      privateBuyer = await connect("/ws?after=0", buyer.cookie);
      await privateBuyer.wait((frame) => frame.type === "READY");
      privateSeller = await connect("/ws?after=0", seller.cookie);
      await privateSeller.wait((frame) => frame.type === "READY");
    },
  );
  await step(
    "DB-worker pause leaves requests pending; engine only emits a persistence plan",
    async () => {
      const pending = await order(buyer.cookie, "BUY", "100", "0.2");
      await until(
        () =>
          prisma.engineCommand.findFirst({ where: { orderId: pending.id } }),
        (command) => !!command?.plannedAt,
        "in-memory matching plan",
      );
      await status(pending.id, buyer.cookie, "PENDING");
      assert.equal(await redis.type(key("exchange:orders")), "stream");
      assert.ok((await redis.xLen(key("exchange:persistence"))) > 0);
      assert.equal(
        (
          await prisma.balance.findUniqueOrThrow({
            where: {
              userId_assetCode: { userId: buyer.id, assetCode: "USDC" },
            },
          })
        ).reserved.toString(),
        "0",
      );
      dbWorker = start("db-worker", "apps/db-worker/src/index.ts");
      await status(pending.id, buyer.cookie, "OPEN");
      const data = await account(buyer.cookie);
      assert.equal(
        data.balances.find((balance: any) => balance.asset === "USDC").reserved,
        "20",
      );
      await publicFeed.wait((frame) =>
        frame.book?.bids.some(
          (level: any) => level[0] === "100" && level[1] === "0.2",
        ),
      );
      const event = await privateBuyer.wait(
        (frame) =>
          frame.type === "EVENT" &&
          frame.data.orders.some(
            (order: any) => order.id === pending.id && order.status === "OPEN",
          ),
      );
      privateBuyer.socket.send(
        JSON.stringify({ type: "ACK", cursor: event.cursor }),
      );
      await cancel(pending.id, buyer.cookie);
      assert.equal(
        (await account(buyer.cookie)).balances.find(
          (balance: any) => balance.asset === "USDC",
        ).reserved,
        "0",
      );
    },
  );
  let first: any,
    second: any,
    buy: any,
    idempotencyKey = randomUUID();
  await step(
    "best price matching, partial fills, refunds and public Pub/Sub",
    async () => {
      first = await order(seller.cookie, "SELL", "101", "0.05");
      await status(first.id, seller.cookie, "OPEN");
      second = await order(seller.cookie, "SELL", "100", "0.05");
      await status(second.id, seller.cookie, "OPEN");
      buy = await order(buyer.cookie, "BUY", "102", "0.075", {
        idempotencyKey,
      });
      await status(buy.id, buyer.cookie, "FILLED");
      await status(first.id, seller.cookie, "PARTIALLY_FILLED");
      await status(second.id, seller.cookie, "FILLED");
      const fills = await prisma.trade.findMany({
        where: { takerOrderId: buy.id },
        orderBy: { ordinal: "asc" },
      });
      assert.deepEqual(
        fills.map((fill) => [fill.price.toString(), fill.quantity.toString()]),
        [
          ["100", "0.05"],
          ["101", "0.025"],
        ],
      );
      const data = await account(buyer.cookie);
      assert.equal(
        data.balances.find((balance: any) => balance.asset === "USDC")
          .available,
        "9992.475",
      );
      assert.equal(
        data.balances.find((balance: any) => balance.asset === "USDC").reserved,
        "0",
      );
      const publicResult = await publicFeed.wait((frame) =>
        frame.trades?.some((trade: any) => trade.id === fills[1]!.id),
      );
      assert.equal(publicResult.tickers[0].lastPrice, "101");
      assert.equal(publicResult.tickers[0].volumeQuote24h, "7.525");
      assert.equal(publicResult.candles.at(-1).open, "100");
      assert.equal(publicResult.candles.at(-1).close, "101");
      assert.equal(JSON.stringify(publicResult).includes(buyer.id), false);
      assert.equal(JSON.stringify(publicResult).includes(first.id), false);
      const privateResult = await privateSeller.wait(
        (frame) =>
          frame.type === "EVENT" &&
          frame.data.trades.some((trade: any) => trade.id === fills[1]!.id),
      );
      assert.equal(JSON.stringify(privateResult).includes(buyer.id), false);
      assert.equal(JSON.stringify(privateResult).includes(buy.id), false);
      privateSeller.socket.send(
        JSON.stringify({ type: "ACK", cursor: privateResult.cursor }),
      );
      assert.ok((await redis.xLen(key("exchange:trades"))) > 0);
      assert.ok((await redis.xLen(key("exchange:balances"))) > 0);
    },
  );
  await step(
    "idempotent order retries cannot trade twice; conflicting keys fail",
    async () => {
      const before = await prisma.trade.count();
      const retried = await order(buyer.cookie, "BUY", "102", "0.075", {
        idempotencyKey,
      });
      assert.equal(retried.id, buy.id);
      assert.equal(await prisma.trade.count(), before);
      const conflict = await request("/api/exchange/order", {
        method: "POST",
        cookie: buyer.cookie,
        body: {
          marketId: "ETH_USDC",
          side: "BUY",
          type: "LIMIT",
          quantity: "0.075",
          price: "103",
          postOnly: false,
          idempotencyKey,
        },
      });
      assert.equal(conflict.status, 409);
      const command = await prisma.engineCommand.findFirstOrThrow({
        where: { orderId: buy.id, type: "PROCESS_ORDER" },
      });
      const ledgerCount = await prisma.ledgerEntry.count();
      const persistence = key("exchange:persistence");
      const duplicate = await redis.xAdd(persistence, "*", {
        payload: JSON.stringify(command.plan),
      });
      await until(
        async () => ({
          groups: await redis.xInfoGroups(persistence),
          pending: (await redis.xPending(persistence, "exchange:db-writer:v1"))
            .pending,
        }),
        (state) =>
          state.groups.some(
            (group) =>
              group.name === "exchange:db-writer:v1" &&
              group["last-delivered-id"] === duplicate,
          ) && state.pending === 0,
        "duplicate persistence acknowledgement",
      );
      assert.equal(await prisma.trade.count(), before);
      assert.equal(await prisma.ledgerEntry.count(), ledgerCount);
      await redis.xAdd(persistence, "*", {
        payload: JSON.stringify({
          ...(command.plan as Record<string, unknown>),
          remainingQuantity: "999",
        }),
      });
      await until(
        () => redis.xLen(`${persistence}:dead`),
        (count) => count === 1,
        "tampered plan quarantine",
      );
      assert.equal(await prisma.ledgerEntry.count(), ledgerCount);
      await cancel(first.id, seller.cookie);
    },
  );
  await step(
    "memory order book recovers resting orders after engine restart",
    async () => {
      const maker = await order(seller.cookie, "SELL", "103", "0.1");
      await status(maker.id, seller.cookie, "OPEN");
      await stop(engine);
      engine = start("engine-restarted", "apps/engine/src/index.ts");
      const taker = await order(buyer.cookie, "BUY", "103", "0.05");
      await status(taker.id, buyer.cookie, "FILLED");
      await status(maker.id, seller.cookie, "PARTIALLY_FILLED");
      await cancel(maker.id, seller.cookie);
    },
  );
  await step("in-memory FIFO priority and self-trade prevention", async () => {
    const older = await order(seller.cookie, "SELL", "104", "0.05");
    await status(older.id, seller.cookie, "OPEN");
    const newer = await order(seller.cookie, "SELL", "104", "0.05");
    await status(newer.id, seller.cookie, "OPEN");
    const taker = await order(buyer.cookie, "BUY", "104", "0.05");
    await status(taker.id, buyer.cookie, "FILLED");
    await status(older.id, seller.cookie, "FILLED");
    await status(newer.id, seller.cookie, "OPEN");
    await cancel(newer.id, seller.cookie);
    const ownBid = await order(buyer.cookie, "BUY", "90", "0.1");
    await status(ownBid.id, buyer.cookie, "OPEN");
    const ownSell = await order(buyer.cookie, "SELL", "90", "0.1");
    assert.equal(
      (await status(ownSell.id, buyer.cookie, "REJECTED")).reason,
      "SELF_TRADE_PREVENTED",
    );
    await status(ownBid.id, buyer.cookie, "OPEN");
    await cancel(ownBid.id, buyer.cookie);
  });
  await step(
    "DB worker persists queued work while engine is stopped; restart drains ACKs",
    async () => {
      await stop(dbWorker);
      const pending = await order(buyer.cookie, "BUY", "105", "0.05");
      await until(
        () =>
          prisma.engineCommand.findFirst({ where: { orderId: pending.id } }),
        (command) => !!command?.plannedAt,
        "durable prepared plan",
      );
      await stop(engine);
      dbWorker = start("db-worker-restarted", "apps/db-worker/src/index.ts");
      await status(pending.id, buyer.cookie, "OPEN");
      assert.equal(
        await prisma.ledgerTransaction.count({
          where: { key: `reserve:${pending.id}` },
        }),
        1,
      );
      engine = start("engine-after-replay", "apps/engine/src/index.ts");
      await cancel(pending.id, buyer.cookie);
    },
  );
  await step(
    "post-only, insufficient funds and empty market orders reject without incorrect debits",
    async () => {
      const before = (await account(buyer.cookie)).balances.find(
        (balance: any) => balance.asset === "USDC",
      ).available;
      const huge = await order(buyer.cookie, "BUY", "100", "200");
      assert.equal(
        (await status(huge.id, buyer.cookie, "REJECTED")).reason,
        "INSUFFICIENT_FUNDS",
      );
      const empty = await order(buyer.cookie, "BUY", undefined, "0.1");
      assert.equal(
        (await status(empty.id, buyer.cookie, "REJECTED")).reason,
        "NO_LIQUIDITY",
      );
      const maker = await order(seller.cookie, "SELL", "110", "0.1");
      await status(maker.id, seller.cookie, "OPEN");
      const postOnly = await order(buyer.cookie, "BUY", "110", "0.1", {
        postOnly: true,
      });
      assert.equal(
        (await status(postOnly.id, buyer.cookie, "REJECTED")).reason,
        "POST_ONLY_WOULD_TAKE",
      );
      await cancel(maker.id, seller.cookie);
      assert.equal(
        (await account(buyer.cookie)).balances.find(
          (balance: any) => balance.asset === "USDC",
        ).available,
        before,
      );
    },
  );
  await step(
    "all candle intervals, local email delivery, inbox privacy and scheduled jobs",
    async () => {
      for (const interval of ["15m", "1H", "4H", "1D"]) {
        const response = await request(
          `/api/market-data?marketId=ETH_USDC&interval=${interval}`,
        );
        assert.equal(response.status, 200);
        assert.ok(response.body.data.candles.length > 0);
      }
      await until(
        () => request("/api/exchange/notifications", { cookie: buyer.cookie }),
        (response) =>
          response.body.data?.some((email: any) =>
            email.subject.startsWith("Trade executed"),
          ),
        "local trade email",
      );
      const emails = (
        await request("/api/exchange/notifications", { cookie: buyer.cookie })
      ).body.data;
      assert.ok(
        emails.some((email: any) => email.subject === "Welcome to Axiom"),
      );
      assert.equal(JSON.stringify(emails).includes(seller.id), false);
      await until(
        () =>
          prisma.backgroundRun.findUnique({ where: { id: "market-clock" } }),
        (run) => !!run && run.count > 0,
        "BullMQ scheduled market job",
      );
    },
  );
  await step(
    "balances reconcile with zero-sum ledgers and streams have no pending work",
    async () => {
      await until(
        async () => ({
          orders: (
            await redis.xPending(key("exchange:orders"), "exchange:matching:v2")
          ).pending,
          db: (
            await redis.xPending(
              key("exchange:persistence"),
              "exchange:db-writer:v1",
            )
          ).pending,
          results: (
            await redis.xPending(
              key("exchange:trades"),
              "exchange:user-events:v1",
            )
          ).pending,
        }),
        (value) => value.orders === 0 && value.db === 0 && value.results === 0,
        "stream acknowledgements",
      );
      const unbalanced = await prisma.$queryRaw<
        any[]
      >`SELECT e."transactionId", b."assetCode" FROM "LedgerEntry" e JOIN "Balance" b ON b.id=e."balanceId" GROUP BY e."transactionId",b."assetCode" HAVING SUM(e.amount)<>0`;
      assert.deepEqual(unbalanced, []);
      const balances = await prisma.balance.findMany();
      for (const balance of balances) {
        const sums = await prisma.ledgerEntry.groupBy({
          by: ["bucket"],
          where: { balanceId: balance.id },
          _sum: { amount: true },
        });
        for (const bucket of ["AVAILABLE", "RESERVED"] as const)
          assert.equal(
            sums
              .find((row) => row.bucket === bucket)
              ?._sum.amount?.toString() ?? "0",
            (bucket === "AVAILABLE"
              ? balance.available
              : balance.reserved
            ).toString(),
          );
      }
    },
  );
  await step(
    "WebSocket service restart restores public snapshots; logout revokes private delivery",
    async () => {
      await stop(websocket);
      websocket = start("websocket-restarted", "apps/websocket/src/index.ts");
      await until(
        () => fetch("http://127.0.0.1:3101/health"),
        (response) => response.ok,
        "WebSocket restart",
      );
      const fresh = await connect(
        "/market-data?marketId=ETH_USDC&interval=15m",
      );
      const frame = await fresh.wait(
        (frame) => frame.type === "MARKET_SNAPSHOT",
      );
      const latest = await prisma.trade.findFirstOrThrow({
        where: { marketId: "ETH_USDC" },
        orderBy: { ordinal: "desc" },
      });
      assert.equal(frame.tickers[0].lastPrice, latest.price.toString());
      const privateFresh = await connect("/ws?after=0", buyer.cookie);
      await privateFresh.wait((frame) => frame.type === "READY");
      assert.equal(
        (
          await request("/api/auth/logout", {
            method: "POST",
            cookie: buyer.cookie,
          })
        ).status,
        200,
      );
      assert.equal(await privateFresh.closed, 4401);
      assert.equal(
        (await request("/api/exchange/account", { cookie: buyer.cookie }))
          .status,
        401,
      );
    },
  );
} catch (error) {
  failed = error;
  console.error(error);
  for (const process of processes)
    console.error(`--- ${process.name} ---\n${process.logs.join("")}`);
} finally {
  for (const socket of sockets) socket.terminate();
  await Promise.all([...processes].map(stop));
  await prisma.$disconnect();
  const keys = await redis.keys(`${namespace}:*`);
  if (keys.length) await redis.del(keys);
  await closeRedis();
  if (!/^flow_test_[a-f0-9]{32}$/.test(schema))
    throw new Error("Unsafe test schema");
  await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
  if (
    dirname(resolve(temp)) !== resolve(tmpdir()) ||
    !basename(temp).startsWith("axiom-full-flow-")
  )
    throw new Error("Unsafe temporary path");
  await rm(temp, { recursive: true, force: true });
  await mkdir(resolve(root, ".test-results"), { recursive: true });
  await writeFile(
    resolve(root, ".test-results/full-flow.json"),
    JSON.stringify({ passed: !failed, steps: report }, null, 2),
  );
}
if (failed) process.exitCode = 1;
else
  console.log(
    `Full flow passed: ${report.length} checks. Report: .test-results/full-flow.json`,
  );

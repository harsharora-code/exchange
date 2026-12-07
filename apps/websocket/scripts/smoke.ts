import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";

const base = new URL(process.env.TEST_BASE_URL ?? "http://127.0.0.1:3000");
const endpoint = new URL(
  process.env.TEST_WS_URL ??
    `ws://${base.hostname}:${process.env.WEBSOCKET_PORT ?? 3001}/ws?after=0`,
);
for (const url of [base, endpoint])
  if (!["localhost", "127.0.0.1"].includes(url.hostname))
    throw new Error("Smoke tests must target local development services");
const sockets = new Set<WebSocket>();
let cookie: string | undefined;
async function request(path: string, method = "GET", body?: unknown) {
  return fetch(new URL(path, base), {
    method,
    headers: {
      Origin: base.origin,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}
async function connect(after = "0") {
  const url = new URL(endpoint);
  url.searchParams.set("after", after);
  const ws = new WebSocket(url, {
    headers: { Origin: base.origin, Cookie: cookie! },
  });
  sockets.add(ws);
  const frames: any[] = [];
  const watchers = new Set<() => void>();
  const closed = new Promise<number>((resolve) =>
    ws.once("close", (code) => {
      sockets.delete(ws);
      resolve(code);
    }),
  );
  ws.on("error", () => {});
  ws.on("message", (raw) => {
    frames.push(JSON.parse(raw.toString()));
    for (const watcher of watchers) watcher();
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  return {
    ws,
    frames,
    closed,
    wait(predicate: (frame: any) => boolean) {
      const found = frames.find(predicate);
      if (found) return Promise.resolve(found);
      return new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => {
          watchers.delete(check);
          reject(
            new Error(
              "WebSocket result timed out; start web, engine, result-consumer and websocket",
            ),
          );
        }, 10000);
        const check = () => {
          const value = frames.find(predicate);
          if (value) {
            clearTimeout(timer);
            watchers.delete(check);
            resolve(value);
          }
        };
        watchers.add(check);
        check();
      });
    },
  };
}

try {
  const created = await request("/api/auth/signup", "POST", {
    email: `ws-smoke-${randomUUID()}@example.test`,
    password: "Websocket-smoke-password-42!",
    name: "WebSocket Smoke Trader",
  });
  assert.equal(created.status, 201, await created.clone().text());
  cookie = created.headers.get("set-cookie")!.split(";")[0]!;
  const client = await connect();
  await client.wait((frame) => frame.type === "READY");
  const submitted = await request("/api/exchange/order", "POST", {
    marketId: "BTC_USDC",
    side: "BUY",
    type: "LIMIT",
    quantity: "0.01",
    price: "90000",
    postOnly: false,
    idempotencyKey: randomUUID(),
  });
  assert.equal(submitted.status, 201, await submitted.clone().text());
  const order = ((await submitted.json()) as any).data;
  const delivery = await client.wait(
    (frame) =>
      frame.type === "EVENT" && frame.data.request?.orderId === order.id,
  );
  assert.equal(delivery.data.type, "USER_ENGINE_RESULT");
  assert.equal(delivery.data.orders[0].status, "REJECTED");
  assert.equal(delivery.data.orders[0].reason, "INSUFFICIENT_FUNDS");
  assert.equal(
    delivery.data.orders.some((saved: any) => "userId" in saved),
    false,
  );
  const page = ((await (await request("/api/exchange/events")).json()) as any)
    .data;
  assert.equal(
    page.events.find((event: any) => event.request?.orderId === order.id)
      .cursor,
    delivery.cursor,
  );
  client.ws.send(JSON.stringify({ type: "ACK", cursor: delivery.cursor }));
  client.ws.close();
  await client.closed;
  const resumed = await connect(delivery.cursor);
  await resumed.wait((frame) => frame.type === "CAUGHT_UP");
  assert.equal(
    resumed.frames.some((frame) => frame.type === "EVENT"),
    false,
  );
  assert.equal((await request("/api/auth/logout", "POST")).status, 200);
  assert.equal(await resumed.closed, 4401);
  console.log(
    "PASS: HTTP session -> order -> engine -> result consumer -> private WebSocket event, ACK/resume, and logout revocation.",
  );
} finally {
  for (const socket of sockets) socket.terminate();
  if (cookie) await request("/api/auth/logout", "POST").catch(() => undefined);
}

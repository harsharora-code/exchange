import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AccountSessionExpired,
  accountSocketUrl,
  createAccountClient,
} from "../lib/exchange/account-client.ts";
import type { AccountSnapshot } from "../lib/exchange/types.ts";

const snapshot = (
  cursor = "0",
  amount = "10",
  userId = "alice",
): AccountSnapshot => ({
  userId,
  cursor,
  orders: [],
  fills: [],
  balances: [{ asset: "USDC", available: amount, reserved: "0" }],
});
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function flush() {
  for (let i = 0; i < 15; i++) await Promise.resolve();
}
class FakeSocket {
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  sent: unknown[] = [];
  close() {
    this.readyState = 3;
  }
  send(value: string) {
    this.sent.push(JSON.parse(value));
  }
  frame(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
  welcome(cursor: string) {
    this.readyState = 1;
    this.onopen?.({});
    this.frame({ type: "READY", version: 1, cursor });
    this.frame({ type: "CAUGHT_UP", cursor });
  }
  event(cursor: string) {
    this.frame({
      type: "EVENT",
      cursor,
      data: { type: "USER_ENGINE_RESULT", version: 1 },
    });
  }
  disconnect(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}
function fixture() {
  const requests: {
    signal: AbortSignal;
    result: ReturnType<typeof deferred<AccountSnapshot>>;
  }[] = [];
  const sockets: { cursor: string; socket: FakeSocket }[] = [];
  const timers: {
    callback: () => void;
    milliseconds: number;
    active: boolean;
  }[] = [];
  let unauthorized = 0;
  const client = createAccountClient({
    userId: "alice",
    fetchSnapshot(signal) {
      const result = deferred<AccountSnapshot>();
      requests.push({ signal, result });
      return result.promise;
    },
    createSocket(cursor) {
      const socket = new FakeSocket();
      sockets.push({ cursor, socket });
      return socket as unknown as WebSocket;
    },
    onUnauthorized() {
      unauthorized++;
    },
    setTimer(callback, milliseconds) {
      const job = { callback, milliseconds, active: true };
      timers.push(job);
      return () => {
        job.active = false;
      };
    },
  });
  function run(milliseconds: number) {
    const job = timers.find(
      (job) => job.active && job.milliseconds === milliseconds,
    );
    assert.ok(job, `Expected a ${milliseconds}ms timer`);
    job.active = false;
    job.callback();
  }
  async function live(cursor = "0") {
    client.start();
    requests[0]!.result.resolve(snapshot(cursor));
    await flush();
    sockets[0]!.socket.welcome(cursor);
    assert.equal(client.getSnapshot().connection, "live");
    return sockets[0]!.socket;
  }
  return {
    client,
    requests,
    sockets,
    timers,
    run,
    live,
    unauthorized: () => unauthorized,
  };
}

test("shares one connection and only acknowledges events covered by a refreshed snapshot", async () => {
  const f = fixture();
  let changes = 0;
  const unsubscribe = f.client.subscribe(() => changes++);
  f.client.subscribe(() => {});
  const socket = await f.live("4");
  f.client.start();
  assert.equal(f.sockets.length, 1);
  assert.equal(f.sockets[0]!.cursor, "4");
  socket.event("7");
  socket.event("8");
  assert.equal(f.requests.length, 1);
  assert.deepEqual(socket.sent, []);
  f.run(25);
  socket.event("9");
  f.requests[1]!.result.resolve(snapshot("8", "8"));
  await flush();
  assert.deepEqual(socket.sent, [{ type: "ACK", cursor: "8" }]);
  assert.equal(
    f.requests.length,
    3,
    "an event newer than the in-flight snapshot requires another read",
  );
  f.requests[2]!.result.resolve(snapshot("9", "7"));
  await flush();
  assert.deepEqual(socket.sent.at(-1), { type: "ACK", cursor: "9" });
  assert.equal(f.client.getSnapshot().data!.balances[0]!.available, "7");
  assert.ok(changes > 0);
  unsubscribe();
  f.client.stop();
});

test("a historical event cannot overwrite a newer funding snapshot", async () => {
  const f = fixture();
  const socket = await f.live();
  const refresh = f.client.refresh();
  f.requests[1]!.result.resolve(snapshot("5", "10000"));
  await refresh;
  socket.event("3");
  assert.deepEqual(socket.sent, [{ type: "ACK", cursor: "3" }]);
  assert.equal(f.requests.length, 2);
  assert.equal(f.client.getSnapshot().data!.balances[0]!.available, "10000");
  f.client.stop();
});

test("failed refresh preserves data and retries before acknowledging", async () => {
  const f = fixture();
  const socket = await f.live();
  socket.event("1");
  f.run(25);
  f.requests[1]!.result.reject(new Error("temporary failure"));
  await flush();
  assert.equal(f.client.getSnapshot().data!.cursor, "0");
  assert.equal(f.client.getSnapshot().connection, "offline");
  assert.deepEqual(socket.sent, []);
  f.run(500);
  f.requests[2]!.result.resolve(snapshot("1"));
  await flush();
  assert.deepEqual(socket.sent, [{ type: "ACK", cursor: "1" }]);
  assert.equal(f.client.getSnapshot().connection, "live");
  f.client.stop();
});

test("reconnect resnapshots and resumes with the latest cursor, ignoring old callbacks", async () => {
  const f = fixture();
  const socket = await f.live("2");
  const oldMessage = socket.onmessage!;
  socket.disconnect();
  assert.equal(f.client.getSnapshot().connection, "reconnecting");
  f.run(500);
  assert.equal(f.sockets.length, 1);
  f.requests[1]!.result.resolve(snapshot("10"));
  await flush();
  assert.equal(f.sockets[1]!.cursor, "10");
  f.sockets[1]!.socket.welcome("10");
  oldMessage({ data: JSON.stringify({ type: "EVENT", cursor: "99" }) });
  assert.equal(f.client.getSnapshot().connection, "live");
  assert.equal(f.requests.length, 2);
  f.run(10000);
  assert.equal(
    f.requests.length,
    2,
    "healthy connections do not poll snapshots",
  );
  f.client.stop();
});

test("manual refresh during an in-flight read forces a second read", async () => {
  const f = fixture();
  await f.live();
  const first = f.client.refresh();
  f.client.refresh();
  f.requests[1]!.result.resolve(snapshot());
  await flush();
  assert.equal(f.requests.length, 3);
  f.requests[2]!.result.resolve(snapshot("0", "10000"));
  await first;
  assert.equal(f.client.getSnapshot().data!.balances[0]!.available, "10000");
  f.client.stop();
});

test("focus during an older read resnapshots before opening a replacement connection", async () => {
  const f = fixture();
  await f.live();
  const refresh = f.client.refresh();
  f.client.resume();
  f.requests[1]!.result.resolve(snapshot());
  await flush();
  assert.equal(f.requests.length, 3);
  assert.equal(f.sockets.length, 1);
  f.requests[2]!.result.resolve(snapshot("0", "10000"));
  await refresh;
  await flush();
  assert.equal(f.sockets.length, 2);
  assert.equal(f.client.getSnapshot().data!.balances[0]!.available, "10000");
  f.client.stop();
});

test("stopping aborts reads and late responses cannot alter a restarted client", async () => {
  const f = fixture();
  f.client.start();
  f.client.stop();
  assert.equal(f.requests[0]!.signal.aborted, true);
  f.client.start();
  f.requests[1]!.result.resolve(snapshot("7"));
  await flush();
  f.requests[0]!.result.resolve(snapshot("0", "999", "bob"));
  await flush();
  assert.equal(f.client.getSnapshot().data!.cursor, "7");
  assert.equal(f.unauthorized(), 0);
  assert.equal(f.sockets.length, 1);
  f.client.stop();
  assert.equal(f.sockets[0]!.socket.readyState, 3);
  assert.equal(f.client.getSnapshot().data, null);
  assert.equal(
    f.timers.some((t) => t.active),
    false,
  );
});

test("expired sessions and changed identities clear private data and stop delivery", async () => {
  for (const cause of ["http", "identity", "socket"]) {
    const f = fixture();
    const socket = await f.live();
    if (cause === "socket") socket.disconnect(4401);
    else {
      const refresh = f.client.refresh();
      if (cause === "http")
        f.requests[1]!.result.reject(new AccountSessionExpired());
      else f.requests[1]!.result.resolve(snapshot("1", "999", "bob"));
      await refresh;
    }
    assert.equal(f.client.getSnapshot().data, null);
    assert.equal(f.client.getSnapshot().connection, "session-expired");
    assert.equal(f.unauthorized(), 1);
    assert.equal(
      f.timers.some((t) => t.active),
      false,
    );
  }
});

test("offline pauses delivery and focus/online resume fetches before reconnecting", async () => {
  const f = fixture();
  const socket = await f.live();
  f.client.offline();
  assert.equal(socket.readyState, 3);
  f.run(10000);
  assert.equal(f.requests.length, 1);
  f.client.resume();
  f.requests[1]!.result.resolve(snapshot("4"));
  await flush();
  assert.equal(f.sockets[1]!.cursor, "4");
  f.sockets[1]!.socket.welcome("4");
  f.client.stop();
});

test("handshake failures retry with backoff while fallback refreshes stay available", async () => {
  const f = fixture();
  f.client.start();
  f.requests[0]!.result.resolve(snapshot());
  await flush();
  // The first 10s timer is the degraded-mode account refresh; the second is the handshake deadline.
  f.run(10000);
  f.requests[1]!.result.resolve(snapshot("1"));
  await flush();
  f.run(10000);
  assert.equal(f.sockets[0]!.socket.readyState, 3);
  f.run(500);
  f.requests[2]!.result.reject(new Error("offline"));
  await flush();
  assert.ok(f.timers.some((t) => t.active && t.milliseconds === 1000));
  f.client.stop();
});

test("socket URL uses local development port and secure deployment URLs", () => {
  const local = {
    protocol: "http:",
    hostname: "localhost",
    origin: "http://localhost:3000",
  };
  assert.equal(accountSocketUrl(local).href, "ws://localhost:3001/ws");
  assert.equal(
    accountSocketUrl(
      { ...local, origin: "http://localhost:3100" },
      undefined,
      3101,
    ).href,
    "ws://localhost:3101/ws",
  );
  const production = {
    protocol: "https:",
    hostname: "exchange.example",
    origin: "https://exchange.example",
  };
  assert.equal(accountSocketUrl(production).href, "wss://exchange.example/ws");
  assert.equal(
    accountSocketUrl(
      production,
      "wss://live.example/ws?token=discarded#fragment",
    ).href,
    "wss://live.example/ws",
  );
  assert.throws(() => accountSocketUrl(production, "ws://live.example/ws"));
  assert.throws(() =>
    accountSocketUrl(local, "ws://user:password@localhost/ws"),
  );
});

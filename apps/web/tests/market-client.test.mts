import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createMarketClient,
  marketQueryString,
} from "../lib/exchange/market-client.ts";
import { groupingSteps } from "../lib/exchange/market-data.ts";
import type { PublicMarketSnapshot } from "@repo/db/market-types";

function snapshot(
  sequence = "1",
  asOf = "2026-12-08T00:00:00.000Z",
  marketId: string | null = "BTC_USDC",
): PublicMarketSnapshot {
  return {
    type: "MARKET_SNAPSHOT",
    version: 1,
    sequence,
    asOf,
    marketId,
    interval: "1H",
    group: marketId ? "0.01" : null,
    tickers: [],
    book: marketId ? { bids: [], asks: [] } : null,
    trades: [],
    candles: [],
  };
}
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
  readyState = 1;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onopen = null;
  onerror = null;
  send() {
    throw new Error("Public feeds must never send private acknowledgements");
  }
  close() {
    this.readyState = 3;
  }
  frame(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
  disconnect() {
    this.readyState = 3;
    this.onclose?.();
  }
}
function fixture() {
  const requests: {
    signal: AbortSignal;
    result: ReturnType<typeof deferred<PublicMarketSnapshot>>;
  }[] = [];
  const sockets: FakeSocket[] = [];
  const timers: { active: boolean; ms: number; callback: () => void }[] = [];
  const client = createMarketClient({
    query: { marketId: "BTC_USDC", interval: "1H" },
    fetchSnapshot(signal) {
      const result = deferred<PublicMarketSnapshot>();
      requests.push({ signal, result });
      return result.promise;
    },
    createSocket() {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    setTimer(callback, ms) {
      const job = { active: true, ms, callback };
      timers.push(job);
      return () => {
        job.active = false;
      };
    },
  });
  function run(ms: number) {
    const job = timers.find((item) => item.active && item.ms === ms);
    assert.ok(job, `Missing ${ms}ms timer`);
    job.active = false;
    job.callback();
  }
  async function live() {
    client.start();
    requests[0]!.result.resolve(snapshot());
    await flush();
    sockets[0]!.frame(snapshot());
    assert.equal(client.getSnapshot().status, "live");
    return sockets[0]!;
  }
  return { client, requests, sockets, timers, run, live };
}

test("public snapshots apply directly without account sessions, ACKs or live HTTP polling", async () => {
  const f = fixture();
  const socket = await f.live();
  const next = snapshot("2");
  next.book!.bids = [["100", "2", "2"]];
  socket.frame(next);
  assert.deepEqual(f.client.getSnapshot().data!.book!.bids, [
    ["100", "2", "2"],
  ]);
  f.run(10000);
  assert.equal(f.requests.length, 1);
  f.client.start();
  assert.equal(f.sockets.length, 1);
  f.client.stop();
});

test("an older HTTP refresh cannot overwrite a newer socket sequence or rolling-window snapshot", async () => {
  const f = fixture();
  const socket = await f.live();
  const request = f.client.refresh();
  socket.frame(snapshot("3"));
  f.requests[1]!.result.resolve(snapshot("2"));
  await request;
  assert.equal(f.client.getSnapshot().data!.sequence, "3");
  socket.frame(snapshot("3", "2026-12-08T00:00:01.000Z"));
  socket.frame(snapshot("3", "2026-12-08T00:00:00.500Z"));
  assert.equal(f.client.getSnapshot().data!.asOf, "2026-12-08T00:00:01.000Z");
  f.client.stop();
});

test("reconnect resnapshots, ignores dead callbacks and recovers after snapshot failure", async () => {
  const f = fixture();
  const old = await f.live();
  const callback = old.onmessage!;
  old.disconnect();
  assert.equal(f.client.getSnapshot().status, "reconnecting");
  f.run(500);
  f.requests[1]!.result.reject(new Error("temporary failure"));
  await flush();
  assert.equal(
    f.sockets.length,
    2,
    "WebSocket delivery can recover even if HTTP was temporarily unavailable",
  );
  f.sockets[1]!.frame(snapshot("4"));
  callback({ data: JSON.stringify(snapshot("99")) });
  assert.equal(f.client.getSnapshot().data!.sequence, "4");
  assert.equal(f.client.getSnapshot().error, "");
  f.client.stop();
});

test("offline and stop abort pending reads; late responses cannot alter a restarted feed", async () => {
  const f = fixture();
  f.client.start();
  f.client.offline();
  assert.equal(f.requests[0]!.signal.aborted, true);
  f.run(10000);
  assert.equal(f.requests.length, 1);
  f.client.resume();
  f.requests[1]!.result.resolve(snapshot("7"));
  await flush();
  f.requests[0]!.result.resolve(snapshot("99"));
  await flush();
  assert.equal(f.client.getSnapshot().data!.sequence, "7");
  const refresh = f.client.refresh();
  f.client.stop();
  assert.equal(f.requests[2]!.signal.aborted, true);
  f.client.start();
  f.requests[3]!.result.resolve(snapshot("8"));
  await flush();
  f.requests[2]!.result.resolve(snapshot("100"));
  await refresh;
  assert.equal(f.client.getSnapshot().data!.sequence, "8");
  f.client.stop();
  assert.equal(
    f.timers.some((timer) => timer.active),
    false,
  );
});

test("wrong market/interval frames are discarded and stalled handshakes reconnect", async () => {
  const f = fixture();
  const socket = await f.live();
  socket.frame(snapshot("2", undefined, "ETH_USDC"));
  assert.equal(socket.readyState, 3);
  assert.equal(f.client.getSnapshot().data!.sequence, "1");
  f.run(500);
  f.requests[1]!.result.resolve(snapshot("3"));
  await flush();
  // Fallback timer precedes the handshake timer.
  f.run(10000);
  f.requests[2]!.result.resolve(snapshot("4"));
  await flush();
  f.run(10000);
  assert.equal(f.sockets[1]!.readyState, 3);
  assert.ok(f.timers.some((timer) => timer.active && timer.ms === 1000));
  f.client.stop();
});

test("query parameters and grouping choices preserve decimal strings", () => {
  assert.equal(marketQueryString({}), "");
  assert.equal(
    marketQueryString({ marketId: "BTC_USDC", interval: "15m", group: "0.1" }),
    "marketId=BTC_USDC&interval=15m&group=0.1",
  );
  assert.deepEqual(groupingSteps("0.01"), ["0.01", "0.1", "1"]);
  assert.deepEqual(groupingSteps("1e-18"), [
    "0.000000000000000001",
    "0.00000000000000001",
    "0.0000000000000001",
  ]);
});

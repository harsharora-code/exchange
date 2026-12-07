import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getRedis, closeRedis } from "../src/client";
import {
  publishEngineResult,
  ensureResultGroup,
  readEngineResults,
  acknowledgeEngineResults,
  claimEngineResults,
  type EngineResult,
} from "../src/results";

function event(sequence: string): EngineResult {
  return {
    version: 1,
    type: "ENGINE_RESULT",
    eventId: `engine:${sequence}`,
    sequence,
    commandId: sequence,
    commandType: "PROCESS_ORDER",
    orderId: randomUUID(),
    userId: randomUUID(),
    marketId: "BTC_USDC",
    idempotencyKey: randomUUID(),
    processedAt: new Date().toISOString(),
    orders: [],
    trades: [],
    balances: [],
  };
}

test("results stream deduplicates retries, fans out to service groups, and recovers unacked deliveries", async () => {
  const redis = await getRedis();
  assert.ok(
    ["127.0.0.1", "localhost"].includes(
      new URL(process.env.REDIS_URL!).hostname,
    ),
    "Use local Redis for stream tests",
  );
  const stream = `axiom:test:results:${randomUUID()}`;
  const first = event("1"),
    second = event("2");
  try {
    assert.equal(await publishEngineResult(first, stream), "1-0");
    await redis.expire(stream, 60);
    assert.equal(await publishEngineResult(first, stream), "1-0");
    assert.equal(await redis.xLen(stream), 1);
    await assert.rejects(
      () => publishEngineResult({ ...first, marketId: "ETH_USDC" }, stream),
      /ENGINE_RESULT_ID_CONFLICT/,
    );
    await publishEngineResult(second, stream);
    // Groups created after publishing still receive backlog from the beginning.
    await ensureResultGroup("http", stream);
    await ensureResultGroup("websocket", stream);
    await ensureResultGroup("http", stream); // idempotent initialization
    const http = await readEngineResults("http", "http-1", { stream });
    const websocket = await readEngineResults("websocket", "ws-1", { stream });
    assert.deepEqual(
      http.map((row) => row.result),
      [first, second],
    );
    assert.deepEqual(
      websocket.map((row) => row.result),
      [first, second],
    );
    assert.deepEqual(await readEngineResults("http", "http-2", { stream }), []);
    assert.equal(
      await acknowledgeEngineResults(
        "http",
        http.map((row) => row.id),
        stream,
      ),
      2,
    );
    // A WebSocket worker crash leaves its deliveries pending for another worker.
    const recovered = await claimEngineResults(
      "websocket",
      "ws-2",
      0,
      "0-0",
      stream,
    );
    assert.deepEqual(
      recovered.messages.map((row) => row.result),
      [first, second],
    );
    assert.equal(
      await acknowledgeEngineResults(
        "websocket",
        recovered.messages.map((row) => row.id),
        stream,
      ),
      2,
    );
    assert.deepEqual(
      await readEngineResults("websocket", "ws-2", { stream, pending: true }),
      [],
    );
    assert.equal(
      await redis.xLen(stream),
      2,
      "acknowledgement does not delete history for other groups",
    );
    await assert.rejects(
      () => publishEngineResult(event("0"), stream),
      /Invalid engine sequence/,
    );
  } finally {
    await redis.del(stream);
    await closeRedis();
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getRedis, closeRedis } from "../src/client";
import { publishOnce, readGroup, ack } from "../src/streams";
test("Streams preserve order, deduplicate publication, retain pending work and recover a crashed consumer", async () => {
  const redis = await getRedis();
  assert.ok(
    ["127.0.0.1", "localhost"].includes(
      new URL(process.env.REDIS_URL!).hostname,
    ),
  );
  const stream = `axiom:test:commands:${randomUUID()}`;
  const group = "test-engine";
  try {
    const first = {
      type: "PROCESS_ORDER",
      orderId: randomUUID(),
      marketId: "BTC_USDC",
    };
    const second = { ...first, type: "CANCEL_ORDER" };
    const id = await publishOnce(stream, "create", first);
    const id2 = await publishOnce(stream, "cancel", second);
    assert.equal(await redis.type(stream), "stream");
    assert.equal(await publishOnce(stream, "create", first), id);
    assert.equal(await redis.xLen(stream), 2);
    await assert.rejects(publishOnce(stream, "create", second), /CONFLICT/);
    const batch = await readGroup(stream, group, "engine-1");
    assert.deepEqual(
      batch.map((row) => JSON.parse(row.message.payload!)),
      [first, second],
    );
    await ack(stream, group, [id]);
    assert.equal((await redis.xPending(stream, group)).pending, 1);
    const replay = await readGroup(stream, group, "engine-restarted", 0);
    assert.equal(replay[0]!.id, id2);
    await ack(stream, group, [id2]);
    assert.equal((await redis.xPending(stream, group)).pending, 0);
  } finally {
    await redis.del([stream, `${stream}:published`]);
    await closeRedis();
  }
});

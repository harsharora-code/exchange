import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  createOrderSchema,
  orderIdSchema,
  symbolSchema,
} from "../server/schemas/exchange-schema.ts";
import { eventsQuerySchema } from "../server/schemas/result-schema.ts";
const order = () => ({
  marketId: "BTC_USDC",
  side: "BUY",
  type: "LIMIT",
  quantity: "0.01",
  price: "90000",
  postOnly: false,
  idempotencyKey: randomUUID(),
});

test("event cursors are bounded bigint strings and client identity cannot be supplied", () => {
  assert.deepEqual(eventsQuerySchema.parse({}), { after: "0", limit: 50 });
  assert.deepEqual(
    eventsQuerySchema.parse({ after: "9007199254740993", limit: "100" }),
    { after: "9007199254740993", limit: 100 },
  );
  for (const query of [
    { after: "-1" },
    { after: "1.5" },
    { after: "9223372036854775808" },
    { limit: "101" },
    { userId: "forged" },
  ]) {
    assert.equal(eventsQuerySchema.safeParse(query).success, false);
  }
});
test("orders keep decimal strings and strip browser-supplied user identity", () => {
  const input = createOrderSchema.parse({ ...order(), userId: "forged-user" });
  assert.equal(input.quantity, "0.01");
  assert.equal("userId" in input, false);
});
test("invalid quantities, prices, order options and parameters are rejected", () => {
  for (const patch of [
    { quantity: "-1" },
    { quantity: "0" },
    { quantity: "0.000" },
    { quantity: 0.01 },
    { price: undefined },
    { type: "MARKET", postOnly: true },
    { marketId: "invalid" },
  ])
    assert.equal(
      createOrderSchema.safeParse({ ...order(), ...patch }).success,
      false,
    );
  assert.equal(orderIdSchema.safeParse("bad id").success, false);
  assert.equal(symbolSchema.safeParse("BTC_USDC").success, true);
  assert.equal(symbolSchema.safeParse("invalid").success, false);
});

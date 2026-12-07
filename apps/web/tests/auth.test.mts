import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join, dirname, basename, resolve } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  createUser,
  authenticate,
  createSession,
  sessionUser,
  deleteSession,
  updateName,
  rateLimit,
  closeAuthStore,
  sessionKey,
} from "../lib/auth-store.ts";
import { getRedis } from "@repo/redis/client";
import { sameOrigin } from "../lib/request-origin.ts";
import { safeRedirect } from "../lib/safe-redirect.ts";

const temp = mkdtempSync(join(tmpdir(), "axiom-auth-test-"));
process.env.AUTH_DB_PATH = join(temp, "test.sqlite");
const sessionNamespace = `auth-test-${randomUUID()}`;
process.env.REDIS_NAMESPACE = sessionNamespace;
after(async () => {
  const redis = await getRedis();
  const keys = await redis.keys(`${sessionNamespace}:*`);
  if (keys.length) await redis.del(keys);
  await closeAuthStore();
  assert.equal(dirname(resolve(temp)), resolve(tmpdir()));
  assert.ok(basename(temp).startsWith("axiom-auth-test-"));
  rmSync(temp, { recursive: true, force: true });
});

test("passwords are hashed; users and sessions persist; logout revokes access", async () => {
  const password = "Test-only-password-23!";
  const user = await createUser("trader@example.test", password, "Test Trader");
  assert.equal("password" in user, false);
  await assert.rejects(
    createUser(user.email, password, "Other"),
    /already exists/,
  );
  assert.equal(await authenticate(user.email, "incorrect"), null);
  assert.equal(await authenticate("absent@example.test", password), null);
  assert.equal((await authenticate(user.email, password))?.id, user.id);
  const session = await createSession(user.id);
  const inspection = new DatabaseSync(process.env.AUTH_DB_PATH!);
  assert.notEqual(
    (
      inspection.prepare("SELECT password FROM users").get() as {
        password: string;
      }
    ).password,
    password,
  );
  assert.equal(sessionKey(session.token).includes(session.token), false);
  assert.equal(
    JSON.parse((await (await getRedis()).get(sessionKey(session.token)))!)
      .userId,
    user.id,
  );
  assert.ok((await (await getRedis()).pTTL(sessionKey(session.token))) > 0);
  inspection.close();
  await closeAuthStore();
  assert.equal((await sessionUser(session.token))?.id, user.id);
  assert.equal(
    Object.getPrototypeOf(await sessionUser(session.token)),
    Object.prototype,
  );
  assert.equal(await sessionUser("invalid-token"), null);
  updateName(user.id, "Updated Trader");
  assert.equal((await sessionUser(session.token))?.name, "Updated Trader");
  await deleteSession(session.token);
  assert.equal(await sessionUser(session.token), null);
});
test("expired sessions and repeated login attempts are rejected", async () => {
  const user = await createUser(
    "expiry@example.test",
    "Test-only-password-23!",
    "Expiry Trader",
  );
  const session = await createSession(user.id);
  await (await getRedis()).pExpire(sessionKey(session.token), 1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await sessionUser(session.token), null);
  assert.equal(rateLimit("test-attempt", 2), true);
  assert.equal(rateLimit("test-attempt", 2), true);
  assert.equal(rateLimit("test-attempt", 2), false);
});
test("origin validation handles Next's internal URL without accepting foreign origins", () => {
  const request = (origin: string, host = "127.0.0.1:3000") =>
    new Request("http://localhost:3000/api/auth/signup", {
      headers: { origin, host },
    });
  assert.equal(sameOrigin(request("http://127.0.0.1:3000")), true);
  assert.equal(sameOrigin(request("https://evil.example")), false);
  assert.equal(sameOrigin(request("http://127.0.0.1:4000")), false);
  assert.equal(sameOrigin(new Request("http://localhost:3000")), false);
  process.env.APP_ORIGIN = "https://exchange.example";
  assert.equal(sameOrigin(request("https://exchange.example")), true);
  assert.equal(sameOrigin(request("http://127.0.0.1:3000")), false);
  delete process.env.APP_ORIGIN;
  assert.equal(safeRedirect("//evil.example"), "/trade/BTC_USDC");
  assert.equal(safeRedirect("/portfolio"), "/portfolio");
});

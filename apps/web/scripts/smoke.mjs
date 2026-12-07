import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const base = process.env.TEST_BASE_URL ?? "http://127.0.0.1:3000";
if (!["127.0.0.1", "localhost"].includes(new URL(base).hostname))
  throw new Error("Smoke tests must target a local development server.");
const email = `smoke-${randomUUID()}@example.test`;
const credentials = {
  email,
  password: "Smoke-only-password-42!",
  name: "Smoke Trader",
};
const publicMarket = await fetch(
  `${base}/api/market-data?marketId=BTC_USDC&interval=15m`,
);
assert.equal(publicMarket.status, 200, await publicMarket.clone().text());
const publicSnapshot = (await publicMarket.json()).data;
assert.equal(publicSnapshot.type, "MARKET_SNAPSHOT");
assert.equal(publicSnapshot.marketId, "BTC_USDC");
assert.equal(publicSnapshot.interval, "15m");
assert.ok(publicSnapshot.book);
assert.equal(JSON.stringify(publicSnapshot).includes("userId"), false);
assert.equal(JSON.stringify(publicSnapshot).includes("orderId"), false);
assert.equal(
  (await fetch(`${base}/api/market-data?userId=forged`)).status,
  400,
);
assert.equal(
  (await fetch(`${base}/api/market-data?marketId=UNKNOWN_USDC`)).status,
  404,
);
async function request(
  path,
  { method = "GET", body, cookie, origin = base, raw } = {},
) {
  return fetch(`${base}${path}`, {
    method,
    redirect: "manual",
    headers: {
      Origin: origin,
      ...(body || raw ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  });
}
assert.equal((await request("/api/exchange/balance")).status, 401);
assert.equal((await request("/api/exchange/account")).status, 401);
assert.equal((await request("/api/exchange/demo-funding")).status, 401);
assert.equal(
  (await request("/api/exchange/demo-funding", { method: "POST", body: {} }))
    .status,
  401,
);
for (const path of [
  "/orders",
  "/fills",
  "/events",
  "/order/example-order",
  "/depth/BTC_USDC",
])
  assert.equal((await request(`/api/exchange${path}`)).status, 401);
assert.equal(
  (
    await request("/api/auth/signup", {
      method: "POST",
      body: credentials,
      origin: "https://foreign.example",
    })
  ).status,
  403,
);
assert.equal(
  (
    await request("/api/auth/signup", {
      method: "POST",
      body: { ...credentials, password: "short" },
    })
  ).status,
  400,
);
const created = await request("/api/auth/signup", {
  method: "POST",
  body: credentials,
});
assert.equal(created.status, 201, await created.clone().text());
const setCookie = created.headers.get("set-cookie");
assert.match(setCookie, /HttpOnly/i);
assert.match(setCookie, /SameSite=lax/i);
const cookie = setCookie.split(";")[0];
assert.equal(
  (await request("/api/auth/signup", { method: "POST", body: credentials }))
    .status,
  409,
);
assert.equal(
  (
    await request("/api/auth/login", {
      method: "POST",
      body: { email, password: "incorrect" },
    })
  ).status,
  401,
);
assert.equal(
  (await request("/api/auth/login", { method: "POST", body: credentials }))
    .status,
  200,
);
assert.equal(
  (await (await request("/api/auth/session", { cookie })).json()).user.email,
  email,
);
const updated = await request("/api/auth/profile", {
  method: "POST",
  cookie,
  body: { name: "Updated Smoke Trader" },
});
assert.equal(updated.status, 200);
assert.equal((await updated.json()).user.name, "Updated Smoke Trader");
const accountResponse = await request("/api/exchange/account", { cookie });
assert.equal(accountResponse.status, 200);
assert.match(accountResponse.headers.get("cache-control"), /no-store/);
const account = (await accountResponse.json()).data;
const session = (await (await request("/api/auth/session", { cookie })).json())
  .user;
assert.equal(account.userId, session.id);
assert.deepEqual(account.orders, []);
assert.deepEqual(account.balances, []);
assert.deepEqual(account.fills, []);
assert.equal(account.cursor, "0");
for (const path of ["/settings", "/trade/BTC_USDC", "/portfolio"]) {
  const page = await request(path, { cookie });
  assert.equal(page.status, 200, `Authenticated rendering: ${path}`);
  assert.equal((await page.text()).includes("Only plain objects"), false);
}
assert.equal((await request("/api/exchange/balance", { cookie })).status, 200);
const order = {
  marketId: "BTC_USDC",
  side: "BUY",
  type: "LIMIT",
  quantity: "0.01",
  price: "90000",
  postOnly: false,
  idempotencyKey: randomUUID(),
};
assert.equal(
  (
    await request("/api/exchange/order", {
      method: "POST",
      cookie,
      body: { ...order, quantity: "-1" },
    })
  ).status,
  400,
);
const submitted = await request("/api/exchange/order", {
  method: "POST",
  cookie,
  body: order,
});
assert.equal(submitted.status, 201, await submitted.clone().text());
const savedOrder = (await submitted.json()).data;
assert.ok(["PENDING", "REJECTED"].includes(savedOrder.status));
assert.equal(savedOrder.marketId, order.marketId);
const retried = await request("/api/exchange/order", {
  method: "POST",
  cookie,
  body: order,
});
assert.equal(retried.status, 201);
assert.equal((await retried.json()).data.id, savedOrder.id);
const conflict = await request("/api/exchange/order", {
  method: "POST",
  cookie,
  body: { ...order, quantity: "0.02" },
});
assert.equal(conflict.status, 409);
// The new account has no funds: a running engine must reject the durable request.
let outcome;
const deadline = Date.now() + 10000;
do {
  outcome = (
    await (
      await request(`/api/exchange/order/${savedOrder.id}`, { cookie })
    ).json()
  ).data;
  if (outcome?.status !== "PENDING") break;
  await new Promise((resolve) => setTimeout(resolve, 100));
} while (Date.now() < deadline);
assert.equal(
  outcome?.status,
  "REJECTED",
  "Start the engine before running HTTP smoke checks.",
);
assert.equal(outcome.reason, "INSUFFICIENT_FUNDS");
let consumed;
const consumerDeadline = Date.now() + 10000;
do {
  const response = await request("/api/exchange/events?after=0&limit=10", {
    cookie,
  });
  assert.equal(response.status, 200);
  const page = (await response.json()).data;
  consumed = page.events.find((event) =>
    event.orders.some((saved) => saved.id === savedOrder.id),
  );
  if (consumed) break;
  await new Promise((resolve) => setTimeout(resolve, 100));
} while (Date.now() < consumerDeadline);
assert.ok(
  consumed,
  "Start the result consumer before running HTTP smoke checks.",
);
assert.equal(consumed.type, "USER_ENGINE_RESULT");
assert.equal(consumed.orders[0].status, "REJECTED");
assert.equal(consumed.request.orderId, savedOrder.id);
assert.equal(
  consumed.orders.some((saved) => "userId" in saved),
  false,
);
assert.equal(
  (
    await (
      await request(`/api/exchange/events?after=${consumed.cursor}`, { cookie })
    ).json()
  ).data.events.length,
  0,
);
for (const query of ["after=-1", "limit=101", "userId=forged"]) {
  assert.equal(
    (await request(`/api/exchange/events?${query}`, { cookie })).status,
    400,
  );
}
const demoStatusResponse = await request("/api/exchange/demo-funding", {
  cookie,
});
assert.equal(demoStatusResponse.status, 200);
assert.equal(demoStatusResponse.headers.get("cache-control"), "no-store");
const demoStatus = (await demoStatusResponse.json()).data;
if (demoStatus.enabled) {
  assert.equal(demoStatus.claimed, false);
  assert.equal(
    (
      await request("/api/exchange/demo-funding", {
        method: "POST",
        cookie,
        body: {},
        origin: "https://foreign.example",
      })
    ).status,
    403,
  );
  for (const body of [
    { userId: randomUUID() },
    { amount: "999999999", asset: "USDC" },
  ]) {
    assert.equal(
      (
        await request("/api/exchange/demo-funding", {
          method: "POST",
          cookie,
          body,
        })
      ).status,
      400,
    );
  }
  const claims = await Promise.all(
    [0, 1].map(() =>
      request("/api/exchange/demo-funding", {
        method: "POST",
        cookie,
        body: {},
      }),
    ),
  );
  assert.deepEqual(
    claims.map((response) => response.status).sort(),
    [200, 201],
  );
  const grantResults = await Promise.all(
    claims.map(async (response) => (await response.json()).data),
  );
  assert.equal(grantResults[0].transactionId, grantResults[1].transactionId);
  const fundedBalances = (
    await (await request("/api/exchange/balance", { cookie })).json()
  ).data;
  for (const [asset, amount] of [
    ["USDC", "10000"],
    ["BTC", "0.1"],
    ["ETH", "1"],
    ["SOL", "10"],
  ]) {
    assert.equal(
      fundedBalances.find((row) => row.asset === asset).available,
      amount,
    );
    assert.equal(
      fundedBalances.find((row) => row.asset === asset).reserved,
      "0",
    );
  }
  assert.equal(
    (await (await request("/api/exchange/demo-funding", { cookie })).json())
      .data.claimed,
    true,
  );
} else {
  assert.equal(
    (
      await request("/api/exchange/demo-funding", {
        method: "POST",
        cookie,
        body: {},
      })
    ).status,
    403,
  );
}
assert.equal(
  (
    await request(`/api/exchange/order/${savedOrder.id}`, {
      method: "DELETE",
      cookie,
    })
  ).status,
  202,
);
for (const path of ["/balance", "/orders", "/fills", "/depth/BTC_USDC"]) {
  const response = await request(`/api/exchange${path}`, { cookie });
  assert.equal(response.status, 200, path);
  assert.equal(response.headers.get("cache-control"), "no-store");
}
assert.equal(
  (
    await request("/api/exchange/order/example-order", {
      method: "DELETE",
      cookie,
    })
  ).status,
  404,
);
assert.equal(
  (
    await request("/api/exchange/order", {
      method: "POST",
      cookie,
      body: order,
      origin: "https://foreign.example",
    })
  ).status,
  403,
);
assert.equal(
  (
    await request("/api/exchange/order/example-order", {
      method: "DELETE",
      cookie,
      origin: "https://foreign.example",
    })
  ).status,
  403,
);
assert.equal(
  (
    await request("/api/exchange/order", {
      method: "POST",
      cookie,
      raw: "{bad-json",
    })
  ).status,
  400,
);
assert.equal(
  (
    await request("/api/exchange/order", {
      method: "POST",
      cookie,
      body: { padding: "x".repeat(20_000) },
    })
  ).status,
  413,
);
assert.equal(
  (await request("/api/exchange/depth/invalid", { cookie })).status,
  400,
);
assert.equal(
  (await request("/api/exchange/order/invalid%20id", { cookie })).status,
  400,
);
assert.equal(
  (await request("/api/auth/logout", { method: "POST", cookie })).status,
  200,
);
assert.equal(
  (await (await request("/api/auth/session", { cookie })).json()).user,
  null,
);
assert.equal((await request("/api/exchange/balance", { cookie })).status, 401);
for (const path of [
  "/markets",
  "/trade/BTC_USDC",
  "/login",
  "/signup",
  "/portfolio",
])
  assert.equal((await request(path)).status, 200, path);
assert.equal((await request("/settings")).status, 307);
assert.equal((await request("/trade/INVALID")).status, 404);
console.log(
  "PASS: HTTP checks covering auth, durable orders, engine processing, consumed private results/cursors, validation, demo funding, and ownership.",
);

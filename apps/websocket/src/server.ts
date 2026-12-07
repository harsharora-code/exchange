import { createServer, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { sessionUser, SESSION_COOKIE } from "@repo/auth/store";
import type { PrismaClient } from "@repo/db/client";
import { readUserInbox, validInboxCursor } from "@repo/db/inbox";
import { parseMarketQuery } from "@repo/db/market-data";
import { createPublicMarketHub } from "./public-market";

type Connection = {
  ws: WebSocket;
  userId: string;
  token: string;
  acknowledged: string;
  sent: string;
  pending: string[];
  busy: boolean;
  alive: boolean;
  caughtUp: boolean;
};
export type DeliveryOptions = {
  prisma: PrismaClient;
  port?: number;
  host?: string;
  origins: string[];
  pollMs?: number;
  heartbeatMs?: number;
  windowSize?: number;
  maxConnections?: number;
  maxPerUser?: number;
  marketPollMs?: number;
};

function tokenFrom(request: IncomingMessage) {
  const values = (request.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${SESSION_COOKIE}=`));
  if (values.length !== 1) return null;
  const token = values[0]!.slice(SESSION_COOKIE.length + 1);
  return /^[a-f0-9]{64}$/.test(token) ? token : null;
}
function reject(socket: Duplex, status: number) {
  const reason = (
    {
      400: "Bad Request",
      401: "Unauthorized",
      403: "Forbidden",
      404: "Not Found",
      429: "Too Many Requests",
      503: "Service Unavailable",
    } as Record<number, string>
  )[status];
  if (!socket.destroyed)
    socket.end(
      `HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
}

export async function startDeliveryServer(options: DeliveryOptions) {
  const windowSize = options.windowSize ?? 50;
  if (!Number.isInteger(windowSize) || windowSize < 1 || windowSize > 100)
    throw new Error("Invalid WebSocket delivery window");
  const origins = new Set(
    options.origins.map((origin) => {
      const parsed = new URL(origin);
      if (!["http:", "https:"].includes(parsed.protocol))
        throw new Error("Frontend Origins must use HTTP or HTTPS");
      return parsed.origin;
    }),
  );
  if (!origins.size)
    throw new Error("At least one frontend Origin is required");
  const connections = new Set<Connection>();
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 1024,
    perMessageDeflate: false,
  });
  let closing = false;
  const publicMarkets = createPublicMarketHub(
    options.prisma,
    options.marketPollMs,
  );
  const http = createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", "application/json");
    response.statusCode = request.url === "/health" ? 200 : 404;
    response.end(
      JSON.stringify(
        request.url === "/health"
          ? { ok: true, service: "websocket" }
          : { error: "Not found" },
      ),
    );
  });

  function send(state: Connection, frame: unknown) {
    if (state.ws.readyState !== WebSocket.OPEN) return false;
    if (state.ws.bufferedAmount > 1024 * 1024) {
      state.ws.close(
        1013,
        "Slow connection; reconnect from your acknowledged cursor",
      );
      return false;
    }
    state.ws.send(JSON.stringify(frame), (error) => {
      if (error) state.ws.terminate();
    });
    return true;
  }
  async function authorized(state: Connection) {
    if ((await sessionUser(state.token))?.id === state.userId) return true;
    state.ws.close(4401, "Session expired or revoked");
    return false;
  }
  async function pump(state: Connection) {
    if (closing || state.busy || state.ws.readyState !== WebSocket.OPEN) return;
    state.busy = true;
    try {
      if (!(await authorized(state)) || state.pending.length >= windowSize)
        return;
      const page = await readUserInbox(
        options.prisma,
        state.userId,
        state.sent,
        windowSize - state.pending.length,
      );
      if (
        closing ||
        state.ws.readyState !== WebSocket.OPEN ||
        !(await authorized(state))
      )
        return;
      if (page.events.length) state.caughtUp = false;
      for (const row of page.events) {
        const cursor = row.id.toString();
        if (!send(state, { type: "EVENT", cursor, data: row.payload })) return;
        state.sent = cursor;
        state.pending.push(cursor);
      }
      if (!page.hasMore && !state.caughtUp) {
        send(state, { type: "CAUGHT_UP", cursor: state.sent });
        state.caughtUp = true;
      }
    } catch {
      state.ws.close(
        1013,
        "Delivery unavailable; reconnect from your acknowledged cursor",
      );
    } finally {
      state.busy = false;
    }
  }
  function connected(
    ws: WebSocket,
    userId: string,
    token: string,
    after: string,
    address: string,
  ) {
    const marketSubscription = publicMarkets.connect(
      ws,
      undefined,
      address,
      false,
    );
    const state: Connection = {
      ws,
      userId,
      token,
      acknowledged: after,
      sent: after,
      pending: [],
      busy: false,
      alive: true,
      caughtUp: false,
    };
    connections.add(state);
    ws.on("error", () => ws.terminate());
    ws.on("close", () => connections.delete(state));
    ws.on("pong", () => {
      state.alive = true;
    });
    ws.on("message", (raw, binary) => {
      try {
        if (binary) throw new Error();
        const message = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (message?.type === "SUBSCRIBE" || message?.type === "UNSUBSCRIBE") {
          marketSubscription.handleMessage(message);
          return;
        }
        if (
          !message ||
          Object.keys(message).sort().join(",") !== "cursor,type" ||
          message.type !== "ACK" ||
          typeof message.cursor !== "string" ||
          !validInboxCursor(message.cursor)
        )
          throw new Error();
        if (message.cursor === state.acknowledged) return;
        const position = state.pending.indexOf(message.cursor);
        if (position < 0) throw new Error();
        state.pending.splice(0, position + 1);
        state.acknowledged = message.cursor;
        void pump(state);
      } catch {
        ws.close(
          1008,
          "Expected ACK with delivered cursor, SUBSCRIBE with marketId, or UNSUBSCRIBE",
        );
      }
    });
    send(state, {
      type: "READY",
      version: 1,
      cursor: after,
      windowSize,
      heartbeatMs: options.heartbeatMs ?? 15000,
    });
    void pump(state);
  }
  async function upgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ) {
    socket.on("error", () => socket.destroy());
    if (closing) return reject(socket, 503);
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname === "/market-data") {
      if (!request.headers.origin || !origins.has(request.headers.origin))
        return reject(socket, 403);
      let query;
      try {
        query = parseMarketQuery(url.searchParams);
      } catch {
        return reject(socket, 400);
      }
      const address = request.socket.remoteAddress ?? "unknown";
      if (
        wss.clients.size >= (options.maxConnections ?? 100) ||
        !publicMarkets.canSubscribe(query, address)
      )
        return reject(socket, 429);
      if (socket.destroyed) return;
      wss.handleUpgrade(request, socket, head, (ws) =>
        publicMarkets.connect(ws, query, address),
      );
      return;
    }
    if (url.pathname !== "/ws") return reject(socket, 404);
    if (
      [...url.searchParams.keys()].some((key) => key !== "after") ||
      url.searchParams.getAll("after").length > 1
    )
      return reject(socket, 400);
    const after = url.searchParams.get("after") ?? "0";
    if (!validInboxCursor(after)) return reject(socket, 400);
    if (!request.headers.origin || !origins.has(request.headers.origin))
      return reject(socket, 403);
    const token = tokenFrom(request);
    const user = token ? await sessionUser(token) : null;
    if (!token || !user) return reject(socket, 401);
    if (
      after !== "0" &&
      !(await options.prisma.userEngineEvent.findFirst({
        where: { userId: user.id, id: BigInt(after) },
        select: { id: true },
      }))
    )
      return reject(socket, 400);
    if (closing) return reject(socket, 503);
    if (
      wss.clients.size >= (options.maxConnections ?? 100) ||
      [...connections].filter((state) => state.userId === user.id).length >=
        (options.maxPerUser ?? 5)
    )
      return reject(socket, 429);
    // Recheck after the asynchronous cursor query before accepting the socket.
    if ((await sessionUser(token))?.id !== user.id) return reject(socket, 401);
    if (socket.destroyed) return;
    wss.handleUpgrade(request, socket, head, (ws) =>
      connected(
        ws,
        user.id,
        token,
        after,
        request.socket.remoteAddress ?? "unknown",
      ),
    );
  }
  http.on("upgrade", (request, socket, head) => {
    void upgrade(request, socket, head).catch(() => reject(socket, 503));
  });
  const polling = setInterval(() => {
    for (const state of connections) void pump(state);
  }, options.pollMs ?? 250);
  const heartbeat = setInterval(() => {
    publicMarkets.heartbeat();
    for (const state of connections) {
      if (!state.alive) {
        state.ws.terminate();
        continue;
      }
      state.alive = false;
      if (state.ws.readyState === WebSocket.OPEN) state.ws.ping();
    }
  }, options.heartbeatMs ?? 15000);
  polling.unref();
  heartbeat.unref();
  try {
    await publicMarkets.start();
    await new Promise<void>((resolve, reject) => {
      http.once("error", reject);
      http.listen(options.port ?? 3001, options.host ?? "127.0.0.1", () => {
        http.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    clearInterval(polling);
    clearInterval(heartbeat);
    await publicMarkets.close();
    wss.close();
    throw error;
  }
  const address = http.address();
  if (!address || typeof address === "string")
    throw new Error("Missing WebSocket server address");
  return {
    port: address.port,
    async close() {
      closing = true;
      clearInterval(polling);
      clearInterval(heartbeat);
      await publicMarkets.close();
      const stopped = new Promise<void>((resolve) =>
        wss.close(() => resolve()),
      );
      for (const state of connections) state.ws.close(1001, "Server stopping");
      const force = setTimeout(() => {
        for (const client of wss.clients) client.terminate();
      }, 500);
      force.unref();
      await Promise.all([
        stopped,
        new Promise<void>((resolve) => http.close(() => resolve())),
      ]);
      clearTimeout(force);
    },
  };
}

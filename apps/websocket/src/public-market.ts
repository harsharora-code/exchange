import { createHash } from "node:crypto";
import { WebSocket } from "ws";
import type { PrismaClient } from "@repo/db/client";
import {
  MarketDataError,
  parseMarketQuery,
  readPublicMarketSnapshot,
} from "@repo/db/market-data";
import type { MarketQuery } from "@repo/db/market-types";
import { subscribeMarketMessages } from "@repo/redis/market";

type Peer = {
  ws: WebSocket;
  alive: boolean;
  address: string;
  heartbeat: boolean;
  topic?: Topic;
};
type Topic = {
  query: MarketQuery;
  peers: Set<Peer>;
  busy: boolean;
  dirty?: boolean;
  fingerprint?: string;
  frame?: string;
};
const keyOf = (query: MarketQuery) =>
  JSON.stringify([query.marketId ?? null, query.interval, query.group ?? null]);

/** One database refresh per topic, regardless of the number of viewers. */
export function createPublicMarketHub(prisma: PrismaClient, pollMs?: number) {
  const topics = new Map<string, Topic>();
  const peers = new Set<Peer>();
  let stopped = false;
  let subscriber:
    Awaited<ReturnType<typeof subscribeMarketMessages>> | undefined;
  let connecting: Promise<void> | undefined;
  async function subscribe() {
    if (stopped || subscriber?.isReady) return;
    if (connecting) return connecting;
    connecting = (async () => {
      if (subscriber?.isOpen) subscriber.destroy();
      subscriber = await subscribeMarketMessages(
        (message) => {
          if (
            message.type === "REFERENCE_TICKER" ||
            message.type === "REFERENCE_CANDLE"
          ) {
            const frame = JSON.stringify(message);
            for (const topic of topics.values())
              if (topic.query.marketId === message.marketId)
                for (const peer of topic.peers) send(peer, frame);
            return;
          }
          for (const topic of topics.values())
            if (
              message.type === "MARKET_CLOCK" ||
              !topic.query.marketId ||
              topic.query.marketId === message.marketId
            )
              void refresh(topic);
        },
        () => {
          if (!stopped)
            for (const topic of topics.values())
              for (const peer of topic.peers)
                peer.ws.close(
                  1013,
                  "Market Pub/Sub disconnected; reconnect for a fresh snapshot",
                );
        },
      );
      for (const topic of topics.values()) void refresh(topic);
    })();
    try {
      await connecting;
    } finally {
      connecting = undefined;
    }
  }
  function send(peer: Peer, frame: string) {
    if (peer.ws.readyState !== WebSocket.OPEN) return;
    if (peer.ws.bufferedAmount > 1024 * 1024) {
      peer.ws.close(1013, "Slow market connection; reconnect for a snapshot");
      return;
    }
    peer.ws.send(frame, (error) => {
      if (error) peer.ws.terminate();
    });
  }
  async function refresh(topic: Topic) {
    if (stopped || !topic.peers.size) return;
    if (topic.busy) {
      topic.dirty = true;
      return;
    }
    topic.busy = true;
    try {
      const snapshot = await readPublicMarketSnapshot(prisma, topic.query);
      if (stopped) return;
      const { asOf: _asOf, ...content } = snapshot;
      const fingerprint = createHash("sha256")
        .update(JSON.stringify(content))
        .digest("hex");
      if (fingerprint !== topic.fingerprint) {
        topic.fingerprint = fingerprint;
        topic.frame = JSON.stringify(snapshot);
        for (const peer of topic.peers) send(peer, topic.frame);
      }
    } catch (error) {
      for (const peer of topic.peers)
        peer.ws.close(
          error instanceof MarketDataError ? 1008 : 1013,
          error instanceof MarketDataError
            ? error.message
            : "Market data unavailable; reconnect for a snapshot",
        );
    } finally {
      topic.busy = false;
      if (topic.dirty) {
        topic.dirty = false;
        void refresh(topic);
      }
    }
  }
  // Production-like polling is intentionally absent: live changes arrive by Pub/Sub.
  // The optional short interval is only used by legacy direct-settlement tests.
  const polling = setInterval(() => {
    void subscribe().catch(() => undefined);
    if (pollMs) for (const topic of topics.values()) void refresh(topic);
  }, pollMs ?? 1000);
  polling.unref();
  return {
    start: subscribe,
    canSubscribe(query: MarketQuery, address: string) {
      let count = 0;
      for (const peer of peers) if (peer.address === address) count++;
      return (
        !stopped && count < 20 && (topics.has(keyOf(query)) || topics.size < 64)
      );
    },
    connect(
      ws: WebSocket,
      query: MarketQuery | undefined,
      address: string,
      listenMessages = true,
    ) {
      const peer: Peer = {
        ws,
        address,
        alive: true,
        heartbeat: listenMessages,
      };
      peers.add(peer);
      function detach() {
        const topic = peer.topic;
        if (!topic) return;
        topic.peers.delete(peer);
        const key = keyOf(topic.query);
        if (!topic.peers.size && topics.get(key) === topic) topics.delete(key);
        peer.topic = undefined;
      }
      function select(query: MarketQuery, acknowledge: boolean) {
        if (stopped || ws.readyState !== WebSocket.OPEN) return;
        const key = keyOf(query);
        const releasesTopic = peer.topic?.peers.size === 1;
        let count = 0;
        for (const item of peers) if (item.address === address) count++;
        if (
          count > 20 ||
          (!topics.has(key) && topics.size >= 64 && !releasesTopic)
        ) {
          ws.close(1008, "Market subscription limit reached");
          return;
        }
        if (peer.topic && keyOf(peer.topic.query) !== key) detach();
        let topic = topics.get(key);
        if (!topic) {
          topic = { query, peers: new Set(), busy: false };
          topics.set(key, topic);
        }
        peer.topic = topic;
        topic.peers.add(peer);
        if (acknowledge)
          send(peer, JSON.stringify({ type: "SUBSCRIBED", ...query }));
        if (topic.frame) send(peer, topic.frame);
        void refresh(topic);
      }
      function handleMessage(value: unknown) {
        if (!value || typeof value !== "object" || Array.isArray(value))
          throw new Error("Expected a subscription object");
        const message = value as Record<string, unknown>;
        if (
          message.type === "UNSUBSCRIBE" &&
          Object.keys(message).length === 1
        ) {
          detach();
          send(peer, JSON.stringify({ type: "UNSUBSCRIBED" }));
          return;
        }
        if (
          message.type !== "SUBSCRIBE" ||
          typeof message.marketId !== "string" ||
          Object.keys(message).some(
            (key) => !["type", "marketId", "interval", "group"].includes(key),
          )
        )
          throw new Error("Expected SUBSCRIBE with a marketId");
        const params = new URLSearchParams();
        for (const key of ["marketId", "interval", "group"])
          if (Object.hasOwn(message, key)) {
            if (typeof message[key] !== "string")
              throw new Error("Subscription values must be strings");
            params.set(key, message[key]);
          }
        select(parseMarketQuery(params), true);
      }
      ws.on("error", () => ws.terminate());
      ws.on("pong", () => {
        peer.alive = true;
      });
      if (listenMessages)
        ws.on("message", (raw, binary) => {
          try {
            if (binary) throw new Error("Expected JSON text");
            handleMessage(JSON.parse(raw.toString()));
          } catch {
            ws.close(1008, "Expected SUBSCRIBE with marketId or UNSUBSCRIBE");
          }
        });
      ws.on("close", () => {
        detach();
        peers.delete(peer);
      });
      if (query) select(query, false);
      return { handleMessage };
    },
    heartbeat() {
      for (const peer of peers) {
        if (!peer.heartbeat) continue;
        if (!peer.alive) {
          peer.ws.terminate();
          continue;
        }
        peer.alive = false;
        if (peer.ws.readyState === WebSocket.OPEN) peer.ws.ping();
      }
    },
    async close() {
      stopped = true;
      clearInterval(polling);
      for (const peer of peers) peer.ws.close(1001, "Server stopping");
      topics.clear();
      peers.clear();
      await connecting?.catch(() => undefined);
      if (subscriber?.isOpen) await subscriber.close();
    },
  };
}

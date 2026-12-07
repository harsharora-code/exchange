import type { MarketQuery, PublicMarketSnapshot } from "@repo/db/market-types";

type Socket = Pick<
  WebSocket,
  | "readyState"
  | "send"
  | "close"
  | "onopen"
  | "onmessage"
  | "onclose"
  | "onerror"
>;
export type MarketFeedState = {
  data: PublicMarketSnapshot | null;
  status: "connecting" | "live" | "reconnecting" | "offline";
  error: string;
};
type Timer = (callback: () => void, milliseconds: number) => () => void;
const timer: Timer = (callback, ms) => {
  const id = setTimeout(callback, ms);
  return () => clearTimeout(id);
};
export function marketQueryString(query: Partial<MarketQuery>) {
  const params = new URLSearchParams();
  if (query.marketId) {
    params.set("marketId", query.marketId);
    params.set("interval", query.interval ?? "1H");
    if (query.group) params.set("group", query.group);
  }
  return params.toString();
}

/** Public snapshots replace state; sequence and timestamp reject stale HTTP/socket races. */
export function createMarketClient(options: {
  query: Partial<MarketQuery>;
  fetchSnapshot: (signal: AbortSignal) => Promise<PublicMarketSnapshot>;
  createSocket: () => Socket;
  setTimer?: Timer;
}) {
  const schedule = options.setTimer ?? timer;
  const initial: MarketFeedState = {
    data: null,
    status: "connecting",
    error: "",
  };
  let state = initial,
    active = false,
    online = true,
    epoch = 0,
    retries = 0;
  let socket: Socket | null = null,
    controller: AbortController | null = null;
  let reading: Promise<boolean> | null = null;
  let cancelRetry: (() => void) | undefined,
    cancelDeadline: (() => void) | undefined,
    cancelFallback: (() => void) | undefined;
  const listeners = new Set<() => void>();
  function update(next: Partial<MarketFeedState>) {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  }
  function apply(snapshot: PublicMarketSnapshot) {
    if (
      snapshot?.type !== "MARKET_SNAPSHOT" ||
      snapshot.version !== 1 ||
      snapshot.marketId !== (options.query.marketId ?? null) ||
      snapshot.interval !== (options.query.interval ?? "1H") ||
      (options.query.group &&
        snapshot.group !==
          options.query.group
            .replace(/(\.\d*?)0+$/, "$1")
            .replace(/\.$/, "")) ||
      typeof snapshot.sequence !== "string" ||
      !/^(0|[1-9]\d{0,18})$/.test(snapshot.sequence) ||
      !Number.isFinite(Date.parse(snapshot.asOf)) ||
      !Array.isArray(snapshot.tickers) ||
      !Array.isArray(snapshot.trades) ||
      !Array.isArray(snapshot.candles) ||
      (snapshot.marketId &&
        (!snapshot.book ||
          !Array.isArray(snapshot.book.bids) ||
          !Array.isArray(snapshot.book.asks)))
    )
      throw new Error("Invalid market snapshot");
    const previous = state.data;
    if (
      previous &&
      (BigInt(snapshot.sequence) < BigInt(previous.sequence) ||
        (snapshot.sequence === previous.sequence &&
          Date.parse(snapshot.asOf) < Date.parse(previous.asOf)))
    )
      return;
    update({ data: snapshot, error: "" });
  }
  function drop() {
    cancelDeadline?.();
    cancelDeadline = undefined;
    const old = socket;
    socket = null;
    if (old) {
      old.onopen = old.onmessage = old.onclose = old.onerror = null;
      try {
        old.close();
      } catch {}
    }
  }
  function retry() {
    if (!active || !online || cancelRetry) return;
    update({ status: state.data ? "reconnecting" : "connecting" });
    cancelRetry = schedule(
      () => {
        cancelRetry = undefined;
        void connect();
      },
      Math.min(10000, 500 * 2 ** Math.min(retries++, 5)),
    );
  }
  function refresh(): Promise<boolean> {
    if (!active || !online) return Promise.resolve(false);
    if (reading) return reading;
    const generation = epoch;
    controller = new AbortController();
    const work = (async () => {
      try {
        const value = await options.fetchSnapshot(controller!.signal);
        if (!active || generation !== epoch) return false;
        apply(value);
        return true;
      } catch {
        if (active && generation === epoch)
          update({
            error: "Market data is temporarily unavailable. Retrying…",
          });
        return false;
      }
    })();
    reading = work;
    void work.finally(() => {
      if (generation === epoch && reading === work) {
        reading = null;
        controller = null;
      }
    });
    return work;
  }
  async function connect() {
    if (!active || !online) return;
    const generation = ++epoch;
    controller?.abort();
    controller = null;
    reading = null;
    drop();
    cancelRetry?.();
    cancelRetry = undefined;
    update({ status: state.data ? "reconnecting" : "connecting" });
    await refresh();
    if (!active || !online || generation !== epoch) return;
    try {
      const target = options.createSocket();
      socket = target;
      let received = false;
      const current = () => active && generation === epoch && socket === target;
      cancelDeadline = schedule(() => {
        if (current() && !received) {
          drop();
          retry();
        }
      }, 10000);
      target.onopen = () => {};
      target.onerror = () => {
        /* close/deadline handles browser connection failures */
      };
      target.onclose = () => {
        if (current()) {
          drop();
          retry();
        }
      };
      target.onmessage = (event) => {
        if (!current()) return;
        try {
          apply(JSON.parse(String(event.data)));
          received = true;
          retries = 0;
          cancelDeadline?.();
          cancelDeadline = undefined;
          update({ status: "live", error: "" });
        } catch {
          drop();
          retry();
        }
      };
    } catch {
      update({ status: "offline" });
      retry();
    }
  }
  function fallback() {
    cancelFallback = schedule(() => {
      if (!active) return;
      if (online && state.status !== "live") void refresh();
      fallback();
    }, 10000);
  }
  function stop() {
    active = false;
    epoch++;
    drop();
    controller?.abort();
    controller = null;
    reading = null;
    cancelRetry?.();
    cancelFallback?.();
    cancelRetry = cancelFallback = undefined;
    update(initial);
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => state,
    getServerSnapshot: () => initial,
    start() {
      if (active) return;
      active = online = true;
      fallback();
      void connect();
    },
    stop,
    refresh,
    resume() {
      if (!active) return;
      online = true;
      retries = 0;
      void connect();
    },
    offline() {
      online = false;
      epoch++;
      controller?.abort();
      controller = null;
      reading = null;
      drop();
      cancelRetry?.();
      cancelRetry = undefined;
      update({ status: "offline" });
    },
  };
}

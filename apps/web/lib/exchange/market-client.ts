import type { MarketQuery, PublicMarketSnapshot } from "@repo/db/market-types";
import type {
  ReferenceCandleMessage,
  ReferenceTickerMessage,
} from "@repo/db/reference-market";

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
    const reference =
      snapshot.reference ??
      (previous?.marketId === snapshot.marketId &&
      previous.interval === snapshot.interval
        ? previous.reference
        : null);
    update({ data: { ...snapshot, reference }, error: "" });
  }
  function applyReference(
    message: ReferenceTickerMessage | ReferenceCandleMessage,
  ) {
    const previous = state.data;
    if (
      !previous ||
      message.version !== 1 ||
      previous.marketId !== message.marketId ||
      message.marketId !== options.query.marketId ||
      message.source !== "Kraken Spot" ||
      typeof message.providerSymbol !== "string" ||
      message.providerSymbol.length > 16 ||
      !Number.isFinite(Date.parse(message.asOf))
    )
      return false;
    if (message.type === "REFERENCE_TICKER") {
      if (
        !Number.isFinite(Number(message.lastPrice)) ||
        (message.bid !== null && !Number.isFinite(Number(message.bid))) ||
        (message.ask !== null && !Number.isFinite(Number(message.ask)))
      )
        return false;
      update({
        data: {
          ...previous,
          reference: {
            source: message.source,
            marketId: message.marketId,
            providerSymbol: message.providerSymbol,
            quoteCurrency: "USD",
            interval: previous.interval,
            asOf: message.asOf,
            lastPrice: message.lastPrice,
            bid: message.bid,
            ask: message.ask,
            candles: previous.reference?.candles ?? [],
          },
        },
        error: "",
      });
      return true;
    }
    if (
      !message.candle ||
      message.interval !== previous.interval ||
      !Number.isFinite(message.candle.time) ||
      ![
        message.candle.open,
        message.candle.high,
        message.candle.low,
        message.candle.close,
        message.candle.volume,
      ].every((value) => Number.isFinite(Number(value)))
    )
      return false;
    const candles = [...(previous.reference?.candles ?? [])];
    const index = candles.findIndex(
      (candle) => candle.time === message.candle.time,
    );
    if (index < 0) candles.push(message.candle);
    else candles[index] = message.candle;
    candles.sort((left, right) => left.time - right.time);
    update({
      data: {
        ...previous,
        reference: {
          source: message.source,
          marketId: message.marketId,
          providerSymbol: message.providerSymbol,
          quoteCurrency: "USD",
          interval: message.interval,
          asOf: message.asOf,
          lastPrice: previous.reference?.lastPrice ?? message.candle.close,
          bid: previous.reference?.bid ?? null,
          ask: previous.reference?.ask ?? null,
          candles: candles.slice(-300),
        },
      },
      error: "",
    });
    return true;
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
          const message = JSON.parse(String(event.data));
          if (
            message?.type === "REFERENCE_TICKER" ||
            message?.type === "REFERENCE_CANDLE"
          ) {
            if (!applyReference(message)) return;
          } else {
            apply(message);
          }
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

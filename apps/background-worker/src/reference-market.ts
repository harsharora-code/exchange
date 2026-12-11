import { createRequire } from "node:module";
import {
  referenceMarkets,
  type ReferenceCandleMessage,
  type ReferenceTickerMessage,
} from "@repo/db/reference-market";
import type { CandleInterval } from "@repo/db/market-types";
import { publishMarketMessage } from "@repo/redis/market";

type KrakenSocket = {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "open", listener: () => void): KrakenSocket;
  on(event: "message", listener: (data: Buffer) => void): KrakenSocket;
  on(event: "error", listener: (error: Error) => void): KrakenSocket;
  on(
    event: "close",
    listener: (code: number, reason: Buffer) => void,
  ): KrakenSocket;
  once(event: "close", listener: () => void): KrakenSocket;
};
const WebSocket = createRequire(import.meta.url)("ws") as {
  new (url: string): KrakenSocket;
  CLOSING: number;
};

const socketUrl = "wss://ws.kraken.com/v2";
const providerIntervals: Record<number, CandleInterval> = {
  15: "15m",
  60: "1H",
  240: "4H",
  1440: "1D",
};
const marketBySymbol = new Map<string, (typeof referenceMarkets)[number]>(
  referenceMarkets.map((market) => [market.providerSymbol, market] as const),
);
const textValue = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? String(value) : null;

/** Read-only external feed; publishes reference frames, never exchange commands. */
export function startReferenceMarketFeed() {
  let socket: KrakenSocket | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryMs = 1000;
  let stopping = false;

  function retry() {
    if (stopping || retryTimer) return;
    const delay = retryMs;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      connect();
    }, delay);
    retryMs = Math.min(30000, retryMs * 2);
    console.warn(`Kraken reference feed retrying in ${delay / 1000}s.`);
  }

  async function publishTicker(row: Record<string, unknown>) {
    const market = marketBySymbol.get(String(row.symbol));
    const lastPrice = textValue(row.last);
    const asOf = textValue(row.timestamp);
    if (!market || !lastPrice || !asOf || !Number.isFinite(Number(lastPrice)))
      return;
    const message: ReferenceTickerMessage = {
      type: "REFERENCE_TICKER",
      version: 1,
      source: "Kraken Spot",
      marketId: market.marketId,
      providerSymbol: market.providerSymbol,
      quoteCurrency: "USD",
      asOf,
      lastPrice,
      bid: textValue(row.bid),
      ask: textValue(row.ask),
    };
    await publishMarketMessage(message);
  }

  async function publishCandle(
    row: Record<string, unknown>,
    interval: CandleInterval,
  ) {
    const market = marketBySymbol.get(String(row.symbol));
    const time = Date.parse(String(row.interval_begin));
    const open = textValue(row.open);
    const high = textValue(row.high);
    const low = textValue(row.low);
    const close = textValue(row.close);
    const volume = textValue(row.volume);
    const asOf = textValue(row.timestamp) ?? new Date().toISOString();
    if (
      !market ||
      !Number.isFinite(time) ||
      !open ||
      !high ||
      !low ||
      !close ||
      !volume
    )
      return;
    const trades = textValue(row.trades) ?? "0";
    const message: ReferenceCandleMessage = {
      type: "REFERENCE_CANDLE",
      version: 1,
      source: "Kraken Spot",
      marketId: market.marketId,
      providerSymbol: market.providerSymbol,
      quoteCurrency: "USD",
      interval,
      asOf,
      candle: {
        time: Math.floor(time / 1000),
        open,
        high,
        low,
        close,
        volume,
        trades,
      },
    };
    await publishMarketMessage(message);
  }

  function connect() {
    if (stopping) return;
    const current = new WebSocket(socketUrl);
    socket = current;
    current.on("open", () => {
      retryMs = 1000;
      const symbols = referenceMarkets.map((market) => market.providerSymbol);
      current.send(
        JSON.stringify({
          method: "subscribe",
          params: { channel: "ticker", symbol: symbols, event_trigger: "bbo" },
        }),
      );
      for (const [minutes, interval] of Object.entries(providerIntervals))
        current.send(
          JSON.stringify({
            method: "subscribe",
            params: {
              channel: "ohlc",
              symbol: symbols,
              interval: Number(minutes),
            },
          }),
        );
      console.log(
        "External reference feed connected: Kraken Spot USD markets.",
      );
    });
    current.on("message", (raw) => {
      try {
        const frame = JSON.parse(raw.toString()) as {
          channel?: string;
          data?: Record<string, unknown>[];
          error?: string;
          method?: string;
          success?: boolean;
          type?: string;
        };
        if (frame.success === false || frame.error) {
          console.warn(
            "Kraken rejected a reference feed subscription:",
            frame.error ?? JSON.stringify(frame),
          );
          return;
        }
        if (!Array.isArray(frame.data)) return;
        if (frame.channel === "ticker")
          for (const row of frame.data)
            void publishTicker(row).catch((error) =>
              console.warn("Reference ticker publish retrying", error.message),
            );
        if (frame.channel === "ohlc") {
          for (const row of frame.data) {
            const minutes = Number(row.interval);
            const interval = providerIntervals[minutes];
            if (interval)
              void publishCandle(row, interval).catch((error) =>
                console.warn(
                  "Reference candle publish retrying",
                  error.message,
                ),
              );
          }
        }
      } catch {
        /* Ignore provider heartbeats and control frames. */
      }
    });
    current.on("error", (error) => {
      console.warn("Kraken reference feed socket error:", error.message);
      current.close();
    });
    current.on("close", (code, reason) => {
      if (socket === current) socket = undefined;
      if (!stopping) {
        console.warn(
          `Kraken reference feed closed (${code}${reason.length ? `: ${reason.toString()}` : ""}).`,
        );
        retry();
      }
    });
  }

  connect();
  return {
    async close() {
      stopping = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = undefined;
      const current = socket;
      socket = undefined;
      if (current && current.readyState < WebSocket.CLOSING) {
        await new Promise<void>((resolve) => {
          current.once("close", () => resolve());
          current.close(1000, "Background worker stopping");
          const timer = setTimeout(resolve, 500);
          timer.unref();
        });
      }
    },
  };
}

import {
  candleIntervals,
  type CandleInterval,
  type PublicBookLevel,
} from "@repo/db/market-types";
import { priceDigits } from "./market-data";

export type DemoCandle = {
  time: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
};

const demoPrices: Record<string, number> = {
  BTC_USDC: 98_000,
  ETH_USDC: 3_400,
  SOL_USDC: 190,
  SUI_USDC: 3.1,
  AVAX_USDC: 35,
  LINK_USDC: 16,
  DOGE_USDC: 0.15,
  HYPE_USDC: 25,
};
const demoQuantityRanges: Record<string, [number, number]> = {
  BTC_USDC: [0.002, 0.08],
  ETH_USDC: [0.03, 1.2],
  SOL_USDC: [1, 30],
  SUI_USDC: [100, 3_000],
  AVAX_USDC: [1, 40],
  LINK_USDC: [2, 80],
  DOGE_USDC: [500, 20_000],
  HYPE_USDC: [0.2, 8],
};

export type DemoOrderBook = {
  asks: PublicBookLevel[];
  bids: PublicBookLevel[];
  midPrice: string;
};

function randomFor(seed: string) {
  let value = 2166136261;
  for (let index = 0; index < seed.length; index++) {
    value ^= seed.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return () => {
    value += 0x6d2b79f5;
    let mixed = value;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable, synthetic chart history for demos; never used as exchange trade data. */
export function makeDemoCandles(
  marketId: string,
  interval: CandleInterval,
  now = Date.now(),
): DemoCandle[] {
  const basePrice = demoPrices[marketId];
  if (!basePrice) return [];

  const seconds = candleIntervals[interval];
  const count = 200;
  const lastTime = Math.floor(now / 1000 / seconds) * seconds;
  const startTime = lastTime - (count - 1) * seconds;
  const volatility =
    interval === "15m"
      ? 0.004
      : interval === "1H"
        ? 0.008
        : interval === "4H"
          ? 0.015
          : 0.025;
  const digits = basePrice >= 100 ? 2 : basePrice >= 1 ? 3 : 6;
  let previousClose = basePrice * 0.82;

  return Array.from({ length: count }, (_, index) => {
    const time = startTime + index * seconds;
    const random = randomFor(`${marketId}:${interval}:${time}`);
    const open = previousClose;
    const wave = Math.sin(index / 13) * volatility * 0.18;
    const close = Math.max(
      basePrice * 0.45,
      open * (1 + (random() - 0.49) * volatility * 2 + wave),
    );
    const high = Math.max(open, close) * (1 + random() * volatility * 0.55);
    const low = Math.min(open, close) * (1 - random() * volatility * 0.55);
    const volume = basePrice * (0.002 + random() * 0.012);
    previousClose = close;

    return {
      time,
      open: open.toFixed(digits),
      high: high.toFixed(digits),
      low: low.toFixed(digits),
      close: close.toFixed(digits),
      volume: volume.toFixed(digits),
    };
  });
}

/** Simulated depth for the demo UI only; it cannot be submitted to matching. */
export function makeDemoOrderBook(
  marketId: string,
  midPrice: number,
  priceIncrement: string,
  grouping = priceIncrement,
  levels = 18,
): DemoOrderBook {
  const quantityRange = demoQuantityRanges[marketId];
  const priceStep = Number(grouping);
  if (
    !quantityRange ||
    !Number.isFinite(midPrice) ||
    midPrice <= 0 ||
    !Number.isFinite(priceStep) ||
    priceStep <= 0
  )
    return { asks: [], bids: [], midPrice: "" };

  const priceDigitsCount = priceDigits(grouping);
  const makeSide = (side: "ask" | "bid"): PublicBookLevel[] => {
    let cumulative = 0;
    return Array.from({ length: levels }, (_, index) => {
      const level = index + 1;
      const random = randomFor(`${marketId}:book:${side}:${grouping}:${level}`);
      const price = midPrice + (side === "ask" ? 1 : -1) * priceStep * level;
      const quantity =
        quantityRange[0] + random() * (quantityRange[1] - quantityRange[0]);
      cumulative += quantity;
      return [
        price.toFixed(priceDigitsCount),
        quantity.toFixed(5),
        cumulative.toFixed(5),
      ];
    });
  };

  return {
    asks: makeSide("ask"),
    bids: makeSide("bid"),
    midPrice: midPrice.toFixed(priceDigits(priceIncrement)),
  };
}

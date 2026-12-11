import type { ReferenceMarketSnapshot } from "./reference-market-types";

/** Public contracts contain no user IDs, order IDs, balances or request keys. */
export const candleIntervals = {
  "15m": 900,
  "1H": 3600,
  "4H": 14400,
  "1D": 86400,
} as const;
export type CandleInterval = keyof typeof candleIntervals;
export type MarketQuery = {
  marketId?: string;
  interval: CandleInterval;
  group?: string;
};
export type PublicTicker = {
  marketId: string;
  base: string;
  quote: string;
  baseName: string;
  priceIncrement: string;
  quantityIncrement: string;
  minOrderValue: string;
  lastPrice: string | null;
  lastTradeAt: string | null;
  change24h: string | null;
  changePercent24h: string | null;
  high24h: string | null;
  low24h: string | null;
  volumeBase24h: string;
  volumeQuote24h: string;
  tradeCount24h: string;
  sparkline: string[];
};
export type PublicTrade = {
  id: string;
  ordinal: string;
  price: string;
  quantity: string;
  side: "BUY" | "SELL";
  createdAt: string;
};
export type PublicCandle = {
  time: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  quoteVolume: string;
  trades: string;
};
export type PublicBookLevel = [
  price: string,
  quantity: string,
  cumulative: string,
];
export type PublicMarketSnapshot = {
  type: "MARKET_SNAPSHOT";
  version: 1;
  sequence: string;
  asOf: string;
  marketId: string | null;
  interval: CandleInterval;
  group: string | null;
  tickers: PublicTicker[];
  book: { bids: PublicBookLevel[]; asks: PublicBookLevel[] } | null;
  trades: PublicTrade[];
  candles: PublicCandle[];
  /** External reference data is displayed separately and never used for matching. */
  reference?: ReferenceMarketSnapshot | null;
};

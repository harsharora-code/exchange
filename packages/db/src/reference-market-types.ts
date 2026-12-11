import type { CandleInterval } from "./market-data-types";

export type ReferenceMarketCandle = {
  time: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  trades: string;
};

export type ReferenceMarketSnapshot = {
  source: "Kraken Spot";
  marketId: string;
  providerSymbol: string;
  quoteCurrency: "USD";
  interval: CandleInterval;
  asOf: string;
  lastPrice: string;
  bid: string | null;
  ask: string | null;
  candles: ReferenceMarketCandle[];
};

export type ReferenceTickerMessage = {
  type: "REFERENCE_TICKER";
  version: 1;
  source: "Kraken Spot";
  marketId: string;
  providerSymbol: string;
  quoteCurrency: "USD";
  asOf: string;
  lastPrice: string;
  bid: string | null;
  ask: string | null;
};

export type ReferenceCandleMessage = {
  type: "REFERENCE_CANDLE";
  version: 1;
  source: "Kraken Spot";
  marketId: string;
  providerSymbol: string;
  quoteCurrency: "USD";
  interval: CandleInterval;
  asOf: string;
  candle: ReferenceMarketCandle;
};

export type ReferenceMarketMessage =
  ReferenceTickerMessage | ReferenceCandleMessage;

export const referenceMarkets = [
  { marketId: "BTC_USDC", providerSymbol: "BTC/USD", restPair: "BTCUSD" },
  { marketId: "ETH_USDC", providerSymbol: "ETH/USD", restPair: "ETHUSD" },
  { marketId: "SOL_USDC", providerSymbol: "SOL/USD", restPair: "SOLUSD" },
  { marketId: "SUI_USDC", providerSymbol: "SUI/USD", restPair: "SUIUSD" },
  { marketId: "AVAX_USDC", providerSymbol: "AVAX/USD", restPair: "AVAXUSD" },
  { marketId: "LINK_USDC", providerSymbol: "LINK/USD", restPair: "LINKUSD" },
  { marketId: "DOGE_USDC", providerSymbol: "DOGE/USD", restPair: "DOGEUSD" },
  { marketId: "HYPE_USDC", providerSymbol: "HYPE/USD", restPair: "HYPEUSD" },
] as const;

export function findReferenceMarket(marketId: string) {
  return referenceMarkets.find((market) => market.marketId === marketId);
}

export const referenceIntervals = {
  "15m": 15,
  "1H": 60,
  "4H": 240,
  "1D": 1440,
} as const satisfies Record<CandleInterval, number>;

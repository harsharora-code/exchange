export type Market = {
  id: string;
  symbol: string;
  name: string;
  icon: string;
  color: string;
};
/** Display metadata only. Prices, statistics, trades and candles come from the exchange. */
export const markets: Market[] = [
  {
    id: "BTC_USDC",
    symbol: "BTC",
    name: "Bitcoin",
    icon: "₿",
    color: "#f7931a",
  },
  {
    id: "ETH_USDC",
    symbol: "ETH",
    name: "Ethereum",
    icon: "Ξ",
    color: "#8494ed",
  },
  {
    id: "SOL_USDC",
    symbol: "SOL",
    name: "Solana",
    icon: "≋",
    color: "#9b85f6",
  },
  { id: "SUI_USDC", symbol: "SUI", name: "Sui", icon: "S", color: "#65aaf8" },
  {
    id: "AVAX_USDC",
    symbol: "AVAX",
    name: "Avalanche",
    icon: "▲",
    color: "#e85252",
  },
  {
    id: "LINK_USDC",
    symbol: "LINK",
    name: "Chainlink",
    icon: "⬡",
    color: "#4469d6",
  },
  {
    id: "DOGE_USDC",
    symbol: "DOGE",
    name: "Dogecoin",
    icon: "Ð",
    color: "#c9aa55",
  },
  {
    id: "HYPE_USDC",
    symbol: "HYPE",
    name: "Hyperliquid",
    icon: "≈",
    color: "#9ee3d0",
  },
];
export function findMarket(id: string) {
  return markets.find((market) => market.id === id);
}
export function priceDigits(increment = "0.01") {
  const [coefficient = "", exponent = "0"] = increment.toLowerCase().split("e");
  return Math.min(
    18,
    Math.max(0, (coefficient.split(".")[1]?.length ?? 0) - Number(exponent)),
  );
}
/** Number conversion is for display only; execution requests retain raw decimal strings. */
export function marketNumber(
  value: string | null | undefined,
  increment?: string,
) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  const digits = increment ? priceDigits(increment) : 2;
  return Number(value).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}
export function marketChange(value: string | null | undefined) {
  return value == null
    ? "—"
    : `${Number(value) > 0 ? "+" : ""}${marketNumber(value)}%`;
}
export function changeClass(value: string | null | undefined) {
  return value == null || Number(value) === 0
    ? "muted"
    : Number(value) > 0
      ? "positive"
      : "negative";
}
export function groupingSteps(increment: string) {
  return [0, 1, 2].map((power) => {
    const [coefficient = "", exponent = "0"] = increment
      .toLowerCase()
      .split("e");
    const digits = coefficient.replace(".", "");
    const point = coefficient.split(".")[0]!.length + Number(exponent) + power;
    const value =
      point <= 0
        ? `0.${"0".repeat(-point)}${digits}`
        : point >= digits.length
          ? digits + "0".repeat(point - digits.length)
          : `${digits.slice(0, point)}.${digits.slice(point)}`;
    return value
      .replace(/^0+(?=\d)/, "")
      .replace(/(\.\d*?)0+$/, "$1")
      .replace(/\.$/, "");
  });
}

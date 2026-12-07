import type { Market } from "@/lib/exchange/market-data";
export function AssetIcon({
  market,
  small = false,
}: {
  market: Pick<Market, "symbol" | "icon" | "color">;
  small?: boolean;
}) {
  return (
    <span
      className={`asset-icon ${small ? "small" : ""}`}
      style={{ background: `${market.color}19`, color: market.color }}
      aria-hidden="true"
    >
      {market.icon}
    </span>
  );
}

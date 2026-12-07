import { notFound } from "next/navigation";
import { TradeTerminal } from "@/components/trade-terminal";
import { findMarket } from "@/lib/exchange/market-data";
export async function generateMetadata({
  params,
}: {
  params: Promise<{ market: string }>;
}) {
  const market = findMarket((await params).market);
  return {
    title: market
      ? `${market.symbol} / USDC · Spot trading`
      : "Market not found",
  };
}
export default async function TradePage({
  params,
}: {
  params: Promise<{ market: string }>;
}) {
  const market = findMarket((await params).market);
  if (!market) notFound();
  return <TradeTerminal key={market.id} market={market} />;
}

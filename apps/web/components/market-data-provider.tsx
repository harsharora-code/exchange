"use client";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { MarketQuery, PublicMarketSnapshot } from "@repo/db/market-types";
import {
  createMarketClient,
  marketQueryString,
  type MarketFeedState,
} from "@/lib/exchange/market-client";
import { accountSocketUrl } from "@/lib/exchange/account-client";
import { markets } from "@/lib/exchange/market-data";
const SocketPortContext = createContext(3001);

export function useMarketFeed(query: Partial<MarketQuery> = {}) {
  const websocketPort = useContext(SocketPortContext);
  const parameters = marketQueryString(query);
  const client = useMemo(
    () =>
      createMarketClient({
        query: Object.fromEntries(
          new URLSearchParams(parameters),
        ) as Partial<MarketQuery>,
        async fetchSnapshot(signal) {
          const response = await fetch(
            `/api/market-data${parameters ? `?${parameters}` : ""}`,
            { cache: "no-store", signal },
          );
          if (!response.ok) throw new Error("Unable to load market data");
          const snapshot = (await response.json()).data as PublicMarketSnapshot;
          const marketId = query.marketId;
          if (!marketId) return snapshot;
          try {
            const referenceResponse = await fetch(
              `/api/reference-market?marketId=${encodeURIComponent(marketId)}&interval=${encodeURIComponent(query.interval ?? "1H")}`,
              { cache: "no-store", signal },
            );
            if (referenceResponse.ok) {
              snapshot.reference = (await referenceResponse.json()).data;
            } else {
              snapshot.reference = null;
            }
          } catch {
            snapshot.reference = null;
          }
          return snapshot;
        },
        createSocket() {
          const configured = process.env.NEXT_PUBLIC_MARKET_DATA_URL;
          const url = accountSocketUrl(
            window.location,
            configured || process.env.NEXT_PUBLIC_WEBSOCKET_URL,
            websocketPort,
          );
          if (!configured)
            url.pathname = url.pathname.replace(/\/[^/]*$/, "/market-data");
          url.search = parameters;
          return new WebSocket(url);
        },
      }),
    [parameters, websocketPort],
  );
  const state = useSyncExternalStore(
    client.subscribe,
    client.getSnapshot,
    client.getServerSnapshot,
  );
  useEffect(() => {
    client.start();
    const resume = () => client.resume();
    const visible = () => {
      if (!document.hidden) resume();
    };
    const offline = () => client.offline();
    window.addEventListener("online", resume);
    window.addEventListener("focus", resume);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", visible);
    return () => {
      client.stop();
      window.removeEventListener("online", resume);
      window.removeEventListener("focus", resume);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [client]);
  return { ...state, refresh: client.refresh };
}
const CatalogContext = createContext<MarketFeedState | null>(null);
function CatalogProvider({ children }: { children: React.ReactNode }) {
  const feed = useMarketFeed();
  return (
    <CatalogContext.Provider value={feed}>{children}</CatalogContext.Provider>
  );
}
export function MarketDataProvider({
  children,
  websocketPort = 3001,
}: {
  children: React.ReactNode;
  websocketPort?: number;
}) {
  return (
    <SocketPortContext.Provider value={websocketPort}>
      <CatalogProvider>{children}</CatalogProvider>
    </SocketPortContext.Provider>
  );
}
export function useMarketCatalog() {
  const feed = useContext(CatalogContext);
  if (!feed) throw new Error("Missing market data provider");
  return {
    ...feed,
    markets: markets.map((market) => ({
      ...market,
      ticker:
        feed.data?.tickers.find((ticker) => ticker.marketId === market.id) ??
        null,
    })),
  };
}
export function MarketFeedStatus({
  status,
  error,
}: Pick<MarketFeedState, "status" | "error">) {
  return (
    <span
      className="market-feed-status"
      data-state={status}
      role="status"
      title={error || "Trades and liquidity from this exchange"}
    >
      <span />
      {status === "live"
        ? "Live market data"
        : status === "connecting"
          ? "Connecting market data"
          : status === "reconnecting"
            ? "Market data reconnecting"
            : "Market updates delayed"}
    </span>
  );
}

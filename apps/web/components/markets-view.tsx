"use client";
import Link from "next/link";
import { useState, useEffect } from "react";
import {
  ArrowDownUp,
  Search,
  Star,
  TrendingUp,
  Flame,
  Zap,
  ChevronRight,
} from "lucide-react";
import { AssetIcon } from "./asset-icon";
import { Sparkline } from "./sparkline";
import { Input } from "./ui/input";
import { Button } from "./ui/button";
import {
  marketNumber,
  marketChange,
  changeClass,
} from "@/lib/exchange/market-data";
import { useMarketCatalog, MarketFeedStatus } from "./market-data-provider";
export function MarketsView() {
  const { markets, status, error } = useMarketCatalog();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All markets");
  const [favorites, setFavorites] = useState<string[]>([]);
  const [sort, setSort] = useState<"default" | "change" | "price">("default");
  useEffect(() => {
    try {
      setFavorites(JSON.parse(localStorage.getItem("axiom-watchlist") ?? "[]"));
    } catch {
      /* Ignore malformed local preference. */
    }
  }, []);
  function toggle(id: string) {
    const next = favorites.includes(id)
      ? favorites.filter((s) => s !== id)
      : [...favorites, id];
    setFavorites(next);
    localStorage.setItem("axiom-watchlist", JSON.stringify(next));
  }
  const shown = markets
    .filter(
      (m) =>
        `${m.symbol} ${m.name}`.toLowerCase().includes(query.toLowerCase()) &&
        (filter !== "Watchlist" || favorites.includes(m.id)),
    )
    .sort((a, b) =>
      sort === "change"
        ? Number(b.ticker?.changePercent24h ?? -Infinity) -
          Number(a.ticker?.changePercent24h ?? -Infinity)
        : sort === "price"
          ? Number(b.ticker?.lastPrice ?? -Infinity) -
            Number(a.ticker?.lastPrice ?? -Infinity)
          : 0,
    );
  return (
    <div className="markets-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">THE MARKET, AT A GLANCE</span>
          <h1>Find your next opportunity.</h1>
          <p>A world of digital assets. One place to trade.</p>
        </div>
        <MarketFeedStatus status={status} error={error} />
      </div>
      <div className="market-highlights">
        {[
          { label: "Bitcoin market", icon: TrendingUp, market: markets[0]! },
          { label: "Ethereum market", icon: Flame, market: markets[1]! },
          { label: "Solana market", icon: Zap, market: markets[2]! },
        ].map(({ label, icon: Icon, market }) => (
          <Link
            className="highlight-card"
            key={label}
            href={`/trade/${market.id}`}
          >
            <div className="highlight-label">
              <span>
                <Icon size={15} />
                {label}
              </span>
              <ChevronRight size={16} />
            </div>
            <div className="highlight-body">
              <AssetIcon market={market} />
              <div>
                <strong>{market.name}</strong>
                <span>{market.symbol}</span>
              </div>
              <Sparkline
                large
                values={market.ticker?.sparkline}
                positive={Number(market.ticker?.changePercent24h ?? 0) >= 0}
              />
            </div>
            <div className="highlight-price">
              <strong>
                {marketNumber(
                  market.ticker?.lastPrice,
                  market.ticker?.priceIncrement,
                )}{" "}
                USDC
              </strong>
              <span className={changeClass(market.ticker?.changePercent24h)}>
                {marketChange(market.ticker?.changePercent24h)}
              </span>
            </div>
          </Link>
        ))}
      </div>
      <section className="market-section">
        <div className="market-controls">
          <div className="line-tabs">
            {["All markets", "Watchlist"].map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={filter === f ? "active" : ""}
              >
                {f === "Watchlist" && <Star size={15} />} {f}
              </button>
            ))}
          </div>
          <div className="market-search">
            <Search size={16} />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search assets"
              aria-label="Search assets"
            />
          </div>
        </div>
        <div className="market-type">
          <span className="type-pill">Spot</span>
          <span>{shown.length} markets</span>
        </div>
        <div className="table-scroll">
          <table className="markets-table">
            <thead>
              <tr>
                <th className="star-column" />
                <th>Name</th>
                <th>
                  <button
                    onClick={() =>
                      setSort(sort === "price" ? "default" : "price")
                    }
                  >
                    Price <ArrowDownUp size={12} />
                  </button>
                </th>
                <th>
                  <button
                    onClick={() =>
                      setSort(sort === "change" ? "default" : "change")
                    }
                  >
                    24h change <ArrowDownUp size={12} />
                  </button>
                </th>
                <th>24h volume</th>
                <th>Last 24 hours</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((m) => (
                <tr key={m.id}>
                  <td>
                    <button
                      className={`favorite-button ${favorites.includes(m.id) ? "favorited" : ""}`}
                      aria-label={`${favorites.includes(m.id) ? "Remove" : "Add"} ${m.symbol} ${favorites.includes(m.id) ? "from" : "to"} watchlist`}
                      onClick={() => toggle(m.id)}
                    >
                      <Star
                        size={16}
                        fill={
                          favorites.includes(m.id) ? "currentColor" : "none"
                        }
                      />
                    </button>
                  </td>
                  <td>
                    <Link href={`/trade/${m.id}`} className="asset-name">
                      <AssetIcon market={m} />
                      <span>
                        <strong>
                          {m.symbol}
                          <small>/ USDC</small>
                        </strong>
                        <small>{m.name}</small>
                      </span>
                    </Link>
                  </td>
                  <td className="numeric">
                    {marketNumber(
                      m.ticker?.lastPrice,
                      m.ticker?.priceIncrement,
                    )}
                  </td>
                  <td
                    className={`${changeClass(m.ticker?.changePercent24h)} numeric`}
                  >
                    {marketChange(m.ticker?.changePercent24h)}
                  </td>
                  <td className="numeric muted">
                    {marketNumber(m.ticker?.volumeQuote24h)}
                  </td>
                  <td>
                    <Sparkline
                      values={m.ticker?.sparkline}
                      positive={Number(m.ticker?.changePercent24h ?? 0) >= 0}
                    />
                  </td>
                  <td>
                    <Button asChild size="sm" variant="secondary">
                      <Link href={`/trade/${m.id}`}>Trade</Link>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!shown.length && (
          <div className="empty-state">
            <Search size={28} />
            <h3>
              {filter === "Watchlist"
                ? "Your watchlist starts here"
                : "No markets found"}
            </h3>
            <p>
              {filter === "Watchlist"
                ? "Star an asset in All markets to keep it close."
                : "Try another name or symbol."}
            </p>
          </div>
        )}
      </section>
      <div className="market-bottom-note">
        <span>Built for a better trading experience.</span>
        <span>Spot markets · USDC pairs</span>
      </div>
    </div>
  );
}

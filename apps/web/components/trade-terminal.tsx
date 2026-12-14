"use client";
import Link from "next/link";
import { useState, useEffect, useMemo } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  ChevronDown,
  Maximize2,
  CandlestickChart,
  SlidersHorizontal,
  BarChart3,
  Star,
  Info,
} from "lucide-react";
import type {
  CandleInterval,
  PublicBookLevel,
  PublicMarketSnapshot,
  PublicTicker,
} from "@repo/db/market-types";
import { AssetIcon } from "./asset-icon";
import { TradingChart } from "./trading-chart";
import {
  makeDemoCandles,
  makeDemoOrderBook,
  type DemoOrderBook,
} from "@/lib/exchange/demo-market-data";
import { OrderForm } from "./order-form";
import { AccountActivity } from "./account-activity";
import { Button } from "./ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "./ui/tabs";
import {
  type Market,
  marketNumber,
  marketChange,
  changeClass,
  groupingSteps,
} from "@/lib/exchange/market-data";
import {
  useMarketFeed,
  useMarketCatalog,
  MarketFeedStatus,
} from "./market-data-provider";

function OrderBook({
  market,
  snapshot,
  ticker,
  demoBook,
  group,
  onGroup,
  onSelect,
}: {
  market: Market;
  snapshot: PublicMarketSnapshot | null;
  ticker: PublicTicker | null;
  demoBook: DemoOrderBook | null;
  group: string;
  onGroup: (value: string) => void;
  onSelect: (price: string) => void;
}) {
  const [view, setView] = useState("both");
  const steps = groupingSteps(ticker?.priceIncrement ?? "0.01");
  const book = demoBook ?? snapshot?.book;
  const rows = (side: "ask" | "bid") => {
    let levels =
      (side === "ask" ? book?.asks : book?.bids)?.slice(
        0,
        view === "both" ? 9 : 18,
      ) ?? [];
    if (!levels.length)
      return (
        <div className="book-empty">
          {demoBook
            ? "Demo depth unavailable"
            : snapshot
              ? `No ${side === "ask" ? "asks" : "bids"} yet`
              : "Loading order book…"}
        </div>
      );
    const max = Math.max(...levels.map((level) => Number(level[2])));
    if (side === "ask") levels = [...levels].reverse();
    return levels.map((level: PublicBookLevel) => {
      const content = (
        <>
          <span
            className="book-bar"
            style={{ width: `${max ? (Number(level[2]) * 100) / max : 0}%` }}
          />
          <span>{level[0]}</span>
          <span>{level[1]}</span>
          <span>{level[2]}</span>
        </>
      );
      return demoBook ? (
        <div
          className={`book-row ${side}`}
          key={level[0]}
          aria-label={`Simulated ${side} price ${level[0]}, size ${level[1]}`}
        >
          {content}
        </div>
      ) : (
        <button
          className={`book-row ${side}`}
          key={level[0]}
          onClick={() => onSelect(level[0])}
          aria-label={`Use price ${level[0]}`}
        >
          {content}
        </button>
      );
    });
  };
  const bidTotal = Number(book?.bids.at(-1)?.[2] ?? 0);
  const askTotal = Number(book?.asks.at(-1)?.[2] ?? 0);
  const bidPercent =
    bidTotal + askTotal > 0
      ? Math.round((bidTotal / (bidTotal + askTotal)) * 100)
      : 50;
  return (
    <section className="order-book panel">
      <Tabs defaultValue="book">
        <div className="panel-tab-header">
          <TabsList className="plain-tabs">
            <TabsTrigger value="book">Book</TabsTrigger>
            <TabsTrigger value="trades">Trades</TabsTrigger>
          </TabsList>
          <div className="book-panel-meta">
            {demoBook && <span className="sample-label">SIMULATED</span>}
            <Info size={13} className="muted" />
          </div>
        </div>
        <TabsContent value="book">
          <div className="book-toolbar">
            <div className="book-views">
              {["both", "bids", "asks"].map((value) => (
                <button
                  key={value}
                  className={view === value ? "active" : ""}
                  onClick={() => setView(value)}
                  aria-label={`Show ${value === "both" ? "both sides" : value}`}
                >
                  {[0, 1, 2].map((index) => (
                    <span
                      key={index}
                      style={{
                        background:
                          value === "asks" || (value === "both" && index === 0)
                            ? "var(--red)"
                            : "var(--green)",
                      }}
                    />
                  ))}
                </button>
              ))}
            </div>
            <select
              aria-label="Order book price grouping"
              value={group}
              onChange={(event) => onGroup(event.target.value)}
            >
              {steps.map((step, index) => (
                <option key={index} value={index === 0 ? "" : step}>
                  {step}
                </option>
              ))}
            </select>
          </div>
          <div className="book-columns">
            <span>Price (USDC)</span>
            <span>Size ({market.symbol})</span>
            <span>Total ({market.symbol})</span>
          </div>
          {view !== "bids" && <div className="book-rows">{rows("ask")}</div>}
          <div
            className={`book-mid ${demoBook ? "muted" : changeClass(ticker?.changePercent24h)}`}
          >
            <strong>
              {marketNumber(
                demoBook?.midPrice ?? ticker?.lastPrice,
                ticker?.priceIncrement,
              )}
            </strong>
            <span>{demoBook ? "Demo midpoint" : "Last trade"}</span>
          </div>
          {view !== "asks" && <div className="book-rows">{rows("bid")}</div>}
          <div
            className="book-ratio"
            aria-label={`${demoBook ? "Simulated " : ""}book depth ${bidPercent}% bids and ${100 - bidPercent}% asks`}
          >
            <span>{bidPercent}%</span>
            <div>
              <span style={{ width: `${bidPercent}%` }} />
            </div>
            <span>{100 - bidPercent}%</span>
          </div>
        </TabsContent>
        <TabsContent value="trades">
          <div className="book-columns">
            <span>Price (USDC)</span>
            <span>Size ({market.symbol})</span>
            <span>Time</span>
          </div>
          {demoBook && (
            <div className="book-demo-note">
              Showing exchange trades; demo depth above is simulated.
            </div>
          )}
          {snapshot?.trades.length ? (
            snapshot.trades.map((trade) => (
              <div key={trade.id} className="recent-trade">
                <span
                  className={trade.side === "BUY" ? "positive" : "negative"}
                >
                  {trade.price}
                </span>
                <span>{trade.quantity}</span>
                <time dateTime={trade.createdAt}>
                  {new Date(trade.createdAt).toLocaleTimeString(undefined, {
                    hour12: false,
                  })}
                </time>
              </div>
            ))
          ) : (
            <div className="book-empty">
              {snapshot ? "No trades yet" : "Loading trades…"}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}

export function TradeTerminal({ market }: { market: Market }) {
  const [interval, setInterval] = useState<CandleInterval>("1H");
  const [chartSource, setChartSource] = useState<
    "demo" | "exchange" | "reference"
  >("demo");
  const [clock, setClock] = useState(Date.now());
  const [group, setGroup] = useState("");
  const [selectedPrice, setSelectedPrice] = useState<{ value: string } | null>(
    null,
  );
  const [chartTab, setChartTab] = useState("chart");
  const [light, setLight] = useState(false),
    [expanded, setExpanded] = useState(false),
    [favorite, setFavorite] = useState(false);
  const catalog = useMarketCatalog();
  const feed = useMarketFeed({
    marketId: market.id,
    interval,
    ...(group ? { group } : {}),
  });
  const ticker =
    feed.data?.tickers[0] ??
    catalog.markets.find((item) => item.id === market.id)?.ticker ??
    null;
  const reference = feed.data?.reference;
  const demoCandles = useMemo(
    () => makeDemoCandles(market.id, interval),
    [market.id, interval],
  );
  const demoBook = useMemo(
    () =>
      makeDemoOrderBook(
        market.id,
        Number(demoCandles.at(-1)?.close),
        ticker?.priceIncrement ?? "0.01",
        group || ticker?.priceIncrement || "0.01",
      ),
    [market.id, demoCandles, ticker?.priceIncrement, group],
  );
  const referenceIsStale =
    !reference || clock - Date.parse(reference.asOf) > 30_000;
  const chartCandles =
    chartSource === "demo"
      ? demoCandles
      : chartSource === "reference"
        ? (reference?.candles ?? [])
        : (feed.data?.candles ?? []);
  const candle = chartCandles.at(-1);
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    try {
      setFavorite(
        JSON.parse(localStorage.getItem("axiom-watchlist") ?? "[]").includes(
          market.id,
        ),
      );
    } catch {
      /* Ignore invalid preference. */
    }
    const update = () =>
      setLight(document.documentElement.dataset.theme === "light");
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, [market.id]);
  function toggleFavorite() {
    let saved: string[] = [];
    try {
      saved = JSON.parse(localStorage.getItem("axiom-watchlist") ?? "[]");
    } catch {
      /* Ignore invalid preference. */
    }
    localStorage.setItem(
      "axiom-watchlist",
      JSON.stringify(
        favorite
          ? saved.filter((id) => id !== market.id)
          : [...saved, market.id],
      ),
    );
    setFavorite(!favorite);
  }
  return (
    <div className={`terminal ${expanded ? "chart-expanded" : ""}`}>
      <div className="ticker-strip">
        <span className="ticker-label">
          <BarChart3 size={14} />
          Spot markets
        </span>
        {catalog.markets.slice(0, 6).map((item) => (
          <Link
            key={item.id}
            href={`/trade/${item.id}`}
            className={item.id === market.id ? "current" : ""}
          >
            <span>{item.symbol}</span>
            <span className={changeClass(item.ticker?.changePercent24h)}>
              {marketChange(item.ticker?.changePercent24h)}
            </span>
          </Link>
        ))}
        <MarketFeedStatus status={feed.status} error={feed.error} />
      </div>
      {feed.error && (
        <div className="market-data-error" role="alert">
          {feed.error} {feed.data && "Showing the last received snapshot."}
          <button onClick={() => void feed.refresh()}>Refresh</button>
        </div>
      )}
      <section className="market-summary panel">
        <div className="market-selector">
          <button
            className={`favorite-button ${favorite ? "favorited" : ""}`}
            aria-label={
              favorite
                ? "Remove market from watchlist"
                : "Add market to watchlist"
            }
            onClick={toggleFavorite}
          >
            <Star size={16} fill={favorite ? "currentColor" : "none"} />
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button className="pair-trigger">
                <AssetIcon market={market} />
                <div>
                  <strong>
                    {market.symbol}
                    <span> / USDC</span>
                  </strong>
                  <small>Spot</small>
                </div>
                <ChevronDown size={16} />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                className="dropdown-menu market-dropdown"
                sideOffset={16}
              >
                {catalog.markets.map((item) => (
                  <DropdownMenu.Item key={item.id} asChild>
                    <Link className="dropdown-item" href={`/trade/${item.id}`}>
                      <AssetIcon market={item} small />
                      {item.symbol} / USDC
                      <span
                        className={changeClass(item.ticker?.changePercent24h)}
                      >
                        {marketChange(item.ticker?.changePercent24h)}
                      </span>
                    </Link>
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
        <div className="summary-last">
          <strong className={changeClass(ticker?.changePercent24h)}>
            {marketNumber(ticker?.lastPrice, ticker?.priceIncrement)}
          </strong>
          <small>
            {ticker?.lastPrice == null
              ? ticker
                ? "No trades yet"
                : feed.error
                  ? "Market data unavailable"
                  : "Loading market…"
              : "Last exchange trade"}
          </small>
        </div>
        <div className="summary-stat">
          <span>24h change</span>
          <strong className={changeClass(ticker?.changePercent24h)}>
            {marketNumber(ticker?.change24h, ticker?.priceIncrement)}{" "}
            <small>{marketChange(ticker?.changePercent24h)}</small>
          </strong>
        </div>
        <div className="summary-stat">
          <span>24h high</span>
          <strong>
            {marketNumber(ticker?.high24h, ticker?.priceIncrement)}
          </strong>
        </div>
        <div className="summary-stat">
          <span>24h low</span>
          <strong>
            {marketNumber(ticker?.low24h, ticker?.priceIncrement)}
          </strong>
        </div>
        <div className="summary-stat">
          <span>24h volume (USDC)</span>
          <strong>{marketNumber(ticker?.volumeQuote24h)}</strong>
        </div>
      </section>
      <div className="terminal-grid">
        <section className="chart-panel panel">
          <Tabs value={chartTab} onValueChange={setChartTab}>
            <div className="panel-tab-header">
              <TabsList className="plain-tabs">
                <TabsTrigger value="chart">Chart</TabsTrigger>
                <TabsTrigger value="info">Market info</TabsTrigger>
              </TabsList>
              <div className="chart-panel-actions">
                <span className="sample-label">
                  {chartSource === "demo"
                    ? "DEMO DATA · SIMULATED"
                    : chartSource === "exchange"
                      ? "EXCHANGE TRADES"
                      : referenceIsStale
                        ? "KRAKEN REFERENCE · STALE"
                        : "KRAKEN REFERENCE · USD"}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={expanded ? "Exit expanded chart" : "Expand chart"}
                  onClick={() => setExpanded(!expanded)}
                >
                  <Maximize2 size={15} />
                </Button>
              </div>
            </div>
            <TabsContent value="chart">
              <div className="chart-toolbar">
                <div className="timeframes" aria-label="Chart price source">
                  <button
                    onClick={() => setChartSource("demo")}
                    className={chartSource === "demo" ? "active" : ""}
                  >
                    Demo
                  </button>
                  <button
                    onClick={() => setChartSource("exchange")}
                    className={chartSource === "exchange" ? "active" : ""}
                  >
                    Exchange
                  </button>
                  <button
                    onClick={() => setChartSource("reference")}
                    className={chartSource === "reference" ? "active" : ""}
                  >
                    Kraken USD
                  </button>
                </div>
                <span className="toolbar-divider" />
                <div className="timeframes">
                  {(["15m", "1H", "4H", "1D"] as const).map((value) => (
                    <button
                      key={value}
                      onClick={() => setInterval(value)}
                      className={interval === value ? "active" : ""}
                    >
                      {value}
                    </button>
                  ))}
                </div>
                <span className="toolbar-divider" />
                <CandlestickChart size={17} />
                <span className="chart-kind">Candles</span>
                <SlidersHorizontal
                  size={15}
                  className="chart-toolbar-end"
                  aria-hidden="true"
                />
              </div>
              <div className="chart-legend">
                <strong>
                  {chartSource === "reference"
                    ? (reference?.providerSymbol ?? `${market.symbol}/USD`)
                    : `${market.symbol}/USDC`}
                </strong>
                <span>·</span>
                <span>{interval}</span>
                {chartSource === "demo" && (
                  <span className="muted">Simulated demo candles</span>
                )}
                {chartSource === "reference" && (
                  <span className={referenceIsStale ? "negative" : "positive"}>
                    {referenceIsStale ? "Reference stale" : "Kraken Spot · USD"}
                  </span>
                )}
                {candle ? (
                  <span
                    className={
                      Number(candle.close) >= Number(candle.open)
                        ? "positive"
                        : "negative"
                    }
                  >
                    O {marketNumber(candle.open, ticker?.priceIncrement)}{" "}
                    <span className="legend-extra">
                      H {marketNumber(candle.high, ticker?.priceIncrement)} L{" "}
                      {marketNumber(candle.low, ticker?.priceIncrement)}
                    </span>{" "}
                    C {marketNumber(candle.close, ticker?.priceIncrement)}
                  </span>
                ) : (
                  <span>
                    {chartSource === "demo"
                      ? "Demo candle history unavailable"
                      : chartSource === "reference"
                        ? reference
                          ? "No Kraken reference candles available"
                          : "Loading Kraken reference…"
                        : feed.data
                          ? "No executions in this period"
                          : "Loading candles…"}
                  </span>
                )}
              </div>
              <div className="chart-watermark" aria-hidden="true">
                {chartSource === "reference"
                  ? (reference?.providerSymbol ?? `${market.symbol}/USD`)
                  : `${market.symbol}/USDC`}
              </div>
              <TradingChart
                key={`${market.id}:${chartSource}`}
                marketId={`${market.id}:${chartSource}`}
                priceIncrement={ticker?.priceIncrement ?? "0.01"}
                data={chartCandles}
                pending={!feed.data}
                interval={interval}
                light={light}
                source={
                  chartSource === "demo"
                    ? "Simulated demo"
                    : chartSource === "reference"
                      ? "Kraken reference"
                      : "Exchange"
                }
              />
            </TabsContent>
            <TabsContent value="info">
              <div className="market-info">
                <AssetIcon market={market} />
                <h2>{market.name}</h2>
                <p>{market.symbol} / USDC spot market</p>
                <dl>
                  <div>
                    <dt>Base asset</dt>
                    <dd>{market.symbol}</dd>
                  </div>
                  <div>
                    <dt>Quote asset</dt>
                    <dd>USDC</dd>
                  </div>
                  <div>
                    <dt>Market type</dt>
                    <dd>Spot</dd>
                  </div>
                  <div>
                    <dt>Price increment</dt>
                    <dd>{ticker?.priceIncrement ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>Quantity increment</dt>
                    <dd>{ticker?.quantityIncrement ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>Minimum order value</dt>
                    <dd>{ticker?.minOrderValue ?? "—"} USDC</dd>
                  </div>
                  <div>
                    <dt>Market data</dt>
                    <dd>Exchange orders and executions</dd>
                  </div>
                </dl>
              </div>
            </TabsContent>
          </Tabs>
        </section>
        <OrderBook
          market={market}
          snapshot={feed.data}
          ticker={ticker}
          demoBook={chartSource === "demo" ? demoBook : null}
          group={group}
          onGroup={setGroup}
          onSelect={(value) => setSelectedPrice({ value })}
        />
        <OrderForm
          key={market.id}
          market={market}
          selectedPrice={selectedPrice}
          lastPrice={ticker?.lastPrice ?? null}
        />
        <AccountActivity />
      </div>
    </div>
  );
}

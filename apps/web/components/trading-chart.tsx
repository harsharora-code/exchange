"use client";
import { useEffect, useRef } from "react";
import {
  CandlestickSeries,
  HistogramSeries,
  createChart,
  ColorType,
  type UTCTimestamp,
  type IChartApi,
  type ISeriesApi,
} from "lightweight-charts";
import { priceDigits } from "@/lib/exchange/market-data";
type ChartCandle = {
  time: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
};
export function TradingChart({
  data,
  marketId,
  priceIncrement,
  pending = false,
  interval,
  light = false,
  source = "Exchange",
}: {
  data: ChartCandle[];
  marketId: string;
  priceIncrement: string;
  pending?: boolean;
  interval: string;
  light?: boolean;
  source?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const current = useRef<{
    chart: IChartApi;
    series: ISeriesApi<"Candlestick">;
    volume: ISeriesApi<"Histogram">;
    fitted: boolean;
  } | null>(null);
  useEffect(() => {
    if (!container.current) return;
    const styles = getComputedStyle(document.documentElement);
    const chart = createChart(container.current, {
      autoSize: false,
      layout: {
        background: {
          type: ColorType.Solid,
          color: styles.getPropertyValue("--panel").trim() || "#141416",
        },
        textColor: "#7a7a84",
        fontFamily: "var(--font-geist-mono), monospace",
        fontSize: 11,
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: "rgba(125,125,140,.07)" },
        horzLines: { color: "rgba(125,125,140,.07)" },
      },
      rightPriceScale: {
        borderVisible: false,
        scaleMargins: { top: 0.12, bottom: 0.25 },
      },
      timeScale: {
        borderVisible: false,
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: {
        mode: 0,
        vertLine: { color: "#62626a", labelBackgroundColor: "#34343a" },
        horzLine: { color: "#62626a", labelBackgroundColor: "#34343a" },
      },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#30bf91",
      downColor: "#ed6573",
      borderVisible: false,
      wickUpColor: "#30bf91",
      wickDownColor: "#ed6573",
      priceFormat: {
        type: "price",
        precision: priceDigits(priceIncrement),
        minMove: Number(priceIncrement),
      },
    });
    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false,
    });
    volume
      .priceScale()
      .applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    current.current = { chart, series, volume, fitted: false };
    const resize = () => {
      if (!container.current) return;
      chart.resize(
        container.current.clientWidth,
        container.current.clientHeight,
      );
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container.current);
    resize();
    return () => {
      observer.disconnect();
      current.current = null;
      chart.remove();
    };
  }, [marketId, interval, priceIncrement, light]);
  useEffect(() => {
    const target = current.current;
    if (!target) return;
    target.series.setData(
      data.map((candle) => ({
        time: candle.time as UTCTimestamp,
        open: Number(candle.open),
        high: Number(candle.high),
        low: Number(candle.low),
        close: Number(candle.close),
      })),
    );
    target.volume.setData(
      data.map((candle) => ({
        time: candle.time as UTCTimestamp,
        value: Number(candle.volume),
        color:
          Number(candle.close) >= Number(candle.open)
            ? "#30bf9138"
            : "#ed657338",
      })),
    );
    if (data.length && !target.fitted) {
      target.chart.timeScale().fitContent();
      target.fitted = true;
    }
  }, [data, marketId, interval, priceIncrement, light]);
  return (
    <div className="chart-live-wrap">
      <div
        ref={container}
        className="trading-chart"
        role="img"
        aria-label={`${source} candlestick chart, ${interval} interval. ${data.length} candles${data.at(-1) ? `, last close ${data.at(-1)!.close}` : ""}.`}
      />
      {!data.length && (
        <div className="chart-empty">
          {pending
            ? `Loading ${source.toLowerCase()} candles…`
            : source === "Exchange"
              ? "No trades in this period yet."
              : "No reference candles available."}
        </div>
      )}
    </div>
  );
}

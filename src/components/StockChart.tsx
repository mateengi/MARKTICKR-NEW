"use client";

import {
  computeBollingerBands,
  computeEMA,
  computeRSI,
  computeSessionVwap,
  computeSMA,
} from "@/lib/indicators";
import {
  AreaSeries,
  BarSeries,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  createChart,
  type ISeriesApi,
  type SeriesType,
  type TickMarkType,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useMemo, useRef, useState } from "react";

type StockChartProps = {
  symbol?: string;
  displayCurrency?: string;
  currencyRate?: number;
  currencySymbol?: string;
  convertible?: boolean;
  defaultMode?: "tradingview" | "converted";
  hideTradingView?: boolean;
  theme?: "oled" | "navy";
};

type Candle = {
  time: string | number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

type IndicatorKey =
  | "volume"
  | "ema20"
  | "ema50"
  | "sma200"
  | "bb"
  | "vwap"
  | "rsi";

type IndicatorState = Record<IndicatorKey, boolean>;

const INDICATOR_OPTIONS: Array<{
  key: IndicatorKey;
  label: string;
  desc: string;
  dotColor: string;
}> = [
  {
    key: "volume",
    label: "Volume",
    desc: "Traded volume histogram bars",
    dotColor: "bg-emerald-400",
  },
  {
    key: "ema20",
    label: "EMA 20",
    desc: "20-bar exponential moving average",
    dotColor: "bg-cyan-400",
  },
  {
    key: "ema50",
    label: "EMA 50",
    desc: "50-bar medium trend line",
    dotColor: "bg-amber-400",
  },
  {
    key: "sma200",
    label: "SMA 200",
    desc: "200-bar long-term trend average",
    dotColor: "bg-purple-400",
  },
  {
    key: "bb",
    label: "Bollinger Bands",
    desc: "20-period ±2σ volatility bands",
    dotColor: "bg-blue-400",
  },
  {
    key: "vwap",
    label: "Session VWAP",
    desc: "Intraday volume-weighted avg price",
    dotColor: "bg-pink-400",
  },
  {
    key: "rsi",
    label: "RSI (14)",
    desc: "Momentum oscillator sub-pane (30/70)",
    dotColor: "bg-violet-400",
  },
];

type ChartPerformance = {
  currentPrice: number | null;
  todayLow: number | null;
  todayHigh: number | null;
  week52Low: number | null;
  week52High: number | null;
  open: number | null;
  prevClose: number | null;
  volume: number | null;
  lowerCircuit: number | null;
  upperCircuit: number | null;
  vwap: number | null;
  vwapIsOfficial: boolean;
  source: string;
};

type IntervalId = "1m" | "3m" | "5m" | "15m" | "30m" | "1h" | "1d" | "1wk";
type ChartStyle = "bars" | "candles" | "hollow" | "area" | "line";

const QUICK_INTERVALS: { id: IntervalId; label: string }[] = [
  { id: "1m", label: "1m" },
  { id: "30m", label: "30m" },
  { id: "1h", label: "1h" },
  { id: "1d", label: "D" },
];

const ALL_INTERVALS: {
  id: IntervalId;
  shortLabel: string;
  fullLabel: string;
  group: "intraday" | "higher";
}[] = [
  { id: "1m", shortLabel: "1m", fullLabel: "1 minute", group: "intraday" },
  { id: "3m", shortLabel: "3m", fullLabel: "3 minutes", group: "intraday" },
  { id: "5m", shortLabel: "5m", fullLabel: "5 minutes", group: "intraday" },
  { id: "15m", shortLabel: "15m", fullLabel: "15 minutes", group: "intraday" },
  { id: "30m", shortLabel: "30m", fullLabel: "30 minutes", group: "intraday" },
  { id: "1h", shortLabel: "1h", fullLabel: "1 hour", group: "intraday" },
  { id: "1d", shortLabel: "D", fullLabel: "1 day", group: "higher" },
  { id: "1wk", shortLabel: "W", fullLabel: "1 week", group: "higher" },
];

const CHART_STYLE_OPTIONS: { id: ChartStyle; label: string }[] = [
  { id: "bars", label: "Bars" },
  { id: "candles", label: "Candles" },
  { id: "hollow", label: "Hollow candles" },
  { id: "line", label: "Line" },
  { id: "area", label: "Area" },
];

const RANGES = [
  { id: "1mo", label: "1M" },
  { id: "3mo", label: "3M" },
  { id: "6mo", label: "6M" },
  { id: "1y", label: "1Y" },
] as const;

function isIntradayInterval(interval: IntervalId): boolean {
  return interval !== "1d" && interval !== "1wk";
}

function ChartStyleIcon({
  styleType,
  className = "h-4 w-4",
}: {
  styleType: ChartStyle;
  className?: string;
}) {
  switch (styleType) {
    case "bars":
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path
            d="M6.5 3.5v13M4 7.5h2.5M6.5 12H9M13.5 5v11.5M11 8.5h2.5M13.5 13H16"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      );
    case "candles":
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path d="M6.5 2.5v3M6.5 14v3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <rect x="4.5" y="5.5" width="4" height="8.5" rx="0.6" stroke="currentColor" strokeWidth="1.5" />
          <path d="M13.5 4.5v2M13.5 13v2.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <rect x="11.5" y="6.5" width="4" height="6.5" rx="0.6" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case "hollow":
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path d="M6.5 2.5v3M6.5 14v3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <rect x="4.5" y="5.5" width="4" height="8.5" rx="0.6" stroke="currentColor" strokeWidth="1.5" />
          <path d="M13.5 4.5v2M13.5 13v2.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <rect x="11.5" y="6.5" width="4" height="6.5" rx="0.6" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case "line":
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path
            d="M3 13.5L7.5 8.5L11.5 11.5L17 5.5"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "area":
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path
            d="M3 14.5L7.5 9L11.5 11.5L17 5.5V15.5H3V14.5Z"
            fill="currentColor"
            fillOpacity="0.24"
          />
          <path
            d="M3 14.5L7.5 9L11.5 11.5L17 5.5"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
  }
}

function formatConvertedPrice(
  value: number,
  currencySymbol: string,
  displayCurrency: string,
  convertible: boolean
): string {
  const abs = Math.abs(value);
  const decimals =
    abs === 0
      ? 2
      : !convertible && abs < 20
        ? 4
        : abs < 1
          ? 4
          : displayCurrency === "JPY" && abs >= 100
            ? 0
            : 2;
  const prefix = !currencySymbol
    ? ""
    : currencySymbol.length > 2
      ? `${currencySymbol} `
      : currencySymbol;

  return `${prefix}${value.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

function formatCandleTimestamp(
  time: string | number,
  timeZone: string
): string {
  if (typeof time === "number") {
    const dt = new Date(time * 1000);
    const formatted = new Intl.DateTimeFormat("en-IN", {
      timeZone,
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(dt);
    return timeZone === "Asia/Kolkata" ? `${formatted} IST` : formatted;
  }
  return String(time);
}

function isNseMarketOpenIst(): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());

  const weekday = parts.find((p) => p.type === "weekday")?.value || "";
  if (weekday === "Sat" || weekday === "Sun") return false;

  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? -1);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? -1);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return false;

  const totalMins = hour * 60 + minute;
  return totalMins >= 9 * 60 + 15 && totalMins <= 15 * 60 + 30;
}

function formatLiveTime(): string {
  return new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export default function StockChart({
  symbol = "NASDAQ:AAPL",
  displayCurrency = "USD",
  currencyRate = 1,
  currencySymbol = "$",
  convertible = true,
  defaultMode = "tradingview",
  hideTradingView = false,
  theme = "oled",
}: StockChartProps) {
  const chartRootRef = useRef<HTMLDivElement>(null);
  const isNearViewportRef = useRef(true);
  const lwContainerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const seriesRef = useRef<ISeriesApi<SeriesType> | null>(null);
  const latestRawCandleRef = useRef<Candle | null>(null);
  const prevPriceRef = useRef<number | null>(null);
  const tickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [activeMode, setActiveMode] = useState<"tradingview" | "converted">(
    hideTradingView ? "converted" : defaultMode
  );
  const [interval, setInterval] = useState<IntervalId>("1d");
  const [chartStyle, setChartStyle] = useState<ChartStyle>("candles");
  const [range, setRange] = useState<"1mo" | "3mo" | "6mo" | "1y">("6mo");
  const [intervalMenuOpen, setIntervalMenuOpen] = useState(false);
  const [styleMenuOpen, setStyleMenuOpen] = useState(false);
  const [indicatorsMenuOpen, setIndicatorsMenuOpen] = useState(false);
  const [indicators, setIndicators] = useState<IndicatorState>({
    volume: true,
    ema20: false,
    ema50: false,
    sma200: false,
    bb: false,
    vwap: false,
    rsi: false,
  });
  const [candles, setCandles] = useState<Candle[]>([]);
  const [chartSource, setChartSource] = useState("");
  const [chartLoading, setChartLoading] = useState(false);
  const [chartError, setChartError] = useState("");
  const [hoveredCandle, setHoveredCandle] = useState<Candle | null>(null);
  const [performance, setPerformance] = useState<ChartPerformance | null>(null);
  const [perfLoading, setPerfLoading] = useState(false);
  const [perfInfoOpen, setPerfInfoOpen] = useState(false);
  const [tickDirection, setTickDirection] = useState<"up" | "down" | null>(null);
  const [lastUpdated, setLastUpdated] = useState("");
  const [retryTick, setRetryTick] = useState(0);

  const effectiveMode = hideTradingView ? "converted" : activeMode;
  const intraday = isIntradayInterval(interval);
  const chartTimeZone = symbol.toUpperCase().startsWith("NSE:")
    ? "Asia/Kolkata"
    : "UTC";

  useEffect(() => {
    const node = chartRootRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          isNearViewportRef.current = entry.isIntersecting;
        }
      },
      { rootMargin: "300px 0px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    function handleOutside(event: MouseEvent) {
      if (
        toolbarRef.current &&
        !toolbarRef.current.contains(event.target as Node)
      ) {
        setIntervalMenuOpen(false);
        setStyleMenuOpen(false);
        setIndicatorsMenuOpen(false);
      }
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIntervalMenuOpen(false);
        setStyleMenuOpen(false);
        setIndicatorsMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  // Live polling only runs on our own Lightweight Charts (India NSE & Candles view),
  // never fetching externally under TradingView iframes (TradingView has its own Details panel).
  useEffect(() => {
    if (effectiveMode !== "converted") return;

    let cancelled = false;
    let activeController: AbortController | null = null;

    const applyLivePerformance = (nextPerf: ChartPerformance) => {
      const nextPrice = nextPerf.currentPrice;
      if (nextPrice !== null) {
        const prev = prevPriceRef.current;
        if (prev !== null && nextPrice !== prev) {
          setTickDirection(nextPrice > prev ? "up" : "down");
          if (tickTimerRef.current) clearTimeout(tickTimerRef.current);
          tickTimerRef.current = setTimeout(() => {
            setTickDirection(null);
          }, 900);
        }
        prevPriceRef.current = nextPrice;

        // Live-update latest series bar in-place without resetting zoom/pan
        if (seriesRef.current && latestRawCandleRef.current) {
          const base = latestRawCandleRef.current;
          const updatedClose = nextPrice;
          const updatedHigh = Math.max(base.high, updatedClose);
          const updatedLow = Math.min(base.low, updatedClose);
          latestRawCandleRef.current = {
            ...base,
            high: updatedHigh,
            low: updatedLow,
            close: updatedClose,
          };

          const seriesTime = (
            typeof base.time === "number"
              ? (base.time as UTCTimestamp)
              : base.time
          ) as Time;

          try {
            if (chartStyle === "area" || chartStyle === "line") {
              seriesRef.current.update({
                time: seriesTime,
                value: updatedClose * currencyRate,
              });
            } else {
              seriesRef.current.update({
                time: seriesTime,
                open: base.open * currencyRate,
                high: updatedHigh * currencyRate,
                low: updatedLow * currencyRate,
                close: updatedClose * currencyRate,
              });
            }
          } catch {
            // Ignore if series was torn down concurrently
          }
        }
      }

      setPerformance(nextPerf);
      setLastUpdated(formatLiveTime());
    };

    async function pollPerformance() {
      if (
        (typeof document !== "undefined" && document.hidden) ||
        !isNearViewportRef.current
      ) {
        return;
      }
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;

      try {
        const preferYahoo = chartSource === "Yahoo Finance" ? "&preferYahoo=1" : "";
        const response = await fetch(
          `/api/chart?symbol=${encodeURIComponent(symbol)}&statsOnly=1${preferYahoo}`,
          { signal: controller.signal }
        );
        if (!response.ok) return;
        const data = await response.json();
        if (!cancelled && data?.performance) {
          applyLivePerformance(data.performance as ChartPerformance);
        }
      } catch {
        // Silently ignore abort or transient network error
      }
    }

    const pollMs = symbol.toUpperCase().startsWith("NSE:")
      ? isNseMarketOpenIst()
        ? 6000
        : 15000
      : 6000;

    const timer = window.setInterval(() => {
      void pollPerformance();
    }, pollMs);

    return () => {
      cancelled = true;
      activeController?.abort();
      window.clearInterval(timer);
      if (tickTimerRef.current) {
        clearTimeout(tickTimerRef.current);
      }
    };
  }, [symbol, effectiveMode, chartStyle, currencyRate, chartSource]);

  // Fetch OHLC candles when in Converted / Candles mode
  useEffect(() => {
    if (effectiveMode !== "converted") return;

    const controller = new AbortController();
    let cancelled = false;

    async function loadCandles() {
      setChartLoading(true);
      setChartError("");
      setPerfLoading(true);

      try {
        const response = await fetch(
          `/api/chart?symbol=${encodeURIComponent(
            symbol
          )}&range=${range}&interval=${interval}`,
          { signal: controller.signal }
        );
        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.error || "Unable to load chart candles.");
        }

        if (!cancelled) {
          const loadedCandles = Array.isArray(data.candles) ? data.candles : [];
          setCandles(loadedCandles);
          latestRawCandleRef.current =
            loadedCandles.length > 0
              ? loadedCandles[loadedCandles.length - 1]
              : null;
          setChartSource(typeof data.source === "string" ? data.source : "");
          if (data?.performance) {
            const perf = data.performance as ChartPerformance;
            setPerformance(perf);
            prevPriceRef.current = perf.currentPrice;
            setLastUpdated(formatLiveTime());
          }
          setHoveredCandle(null);
        }
      } catch (error) {
        if (controller.signal.aborted || cancelled) return;
        setChartError(
          error instanceof Error
            ? error.message
            : "Unable to load converted chart."
        );
      } finally {
        if (!cancelled) {
          setChartLoading(false);
          setPerfLoading(false);
        }
      }
    }

    void loadCandles();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [symbol, range, interval, effectiveMode, retryTick]);

  const convertedCandles = useMemo(
    () =>
      candles.map((c) => ({
        time: (typeof c.time === "number"
          ? (c.time as UTCTimestamp)
          : c.time) as Time,
        open: c.open * currencyRate,
        high: c.high * currencyRate,
        low: c.low * currencyRate,
        close: c.close * currencyRate,
        volume: c.volume ?? 0,
      })),
    [candles, currencyRate]
  );

  const indicatorOutputs = useMemo(() => {
    const ema20 = indicators.ema20 ? computeEMA(convertedCandles, 20) : [];
    const ema50 = indicators.ema50 ? computeEMA(convertedCandles, 50) : [];
    const sma200 = indicators.sma200 ? computeSMA(convertedCandles, 200) : [];
    const bb = indicators.bb
      ? computeBollingerBands(convertedCandles, 20, 2)
      : { upper: [], middle: [], lower: [] };
    const vwap = indicators.vwap
      ? computeSessionVwap(convertedCandles, chartTimeZone)
      : [];
    const rsi = indicators.rsi ? computeRSI(convertedCandles, 14) : [];

    const toLookup = (pts: Array<{ time: Time; value: number }>) => {
      const m = new Map<string, number>();
      for (const p of pts) m.set(String(p.time), p.value);
      return m;
    };

    const volMap = new Map<string, number>();
    for (const bar of convertedCandles) {
      if (bar.volume > 0) volMap.set(String(bar.time), bar.volume);
    }

    return {
      ema20,
      ema50,
      sma200,
      bb,
      vwap,
      rsi,
      ema20Map: toLookup(ema20),
      ema50Map: toLookup(ema50),
      sma200Map: toLookup(sma200),
      vwapMap: toLookup(vwap),
      rsiMap: toLookup(rsi),
      volMap,
    };
  }, [convertedCandles, indicators, chartTimeZone]);

  // Render Lightweight Charts series matching selected chartStyle, interval & active indicators
  useEffect(() => {
    if (effectiveMode !== "converted" || convertedCandles.length === 0) return;

    const container = lwContainerRef.current;
    if (!container) return;

    const candleByKey = new Map<string, Candle>();
    for (let i = 0; i < candles.length; i++) {
      const raw = candles[i];
      const conv = convertedCandles[i];
      candleByKey.set(String(raw.time), {
        time: raw.time,
        open: conv.open,
        high: conv.high,
        low: conv.low,
        close: conv.close,
        volume: conv.volume,
      });
    }

    const chartHeight = indicators.rsi ? 550 : 460;

    const chart = createChart(container, {
      autoSize: true,
      height: chartHeight,
      layout: {
        background: { color: theme === "navy" ? "#07111f" : "#02040a" },
        textColor: "#cbd5e1",
      },
      grid: {
        vertLines: { color: theme === "navy" ? "#1e293b" : "#111827" },
        horzLines: { color: theme === "navy" ? "#1e293b" : "#111827" },
      },
      rightPriceScale: {
        borderColor: "#334155",
      },
      timeScale: {
        borderColor: "#334155",
        timeVisible: intraday,
        secondsVisible: false,
        tickMarkFormatter: intraday
          ? (time: Time, tickMarkType: TickMarkType) => {
              if (typeof time !== "number") return null;
              const dt = new Date(time * 1000);
              if (Number(tickMarkType) <= 2) {
                return new Intl.DateTimeFormat("en-IN", {
                  timeZone: chartTimeZone,
                  day: "2-digit",
                  month: "short",
                }).format(dt);
              }
              return new Intl.DateTimeFormat("en-IN", {
                timeZone: chartTimeZone,
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
              }).format(dt);
            }
          : undefined,
      },
      localization: {
        priceFormatter: (price: number) =>
          formatConvertedPrice(
            price,
            currencySymbol,
            displayCurrency,
            convertible
          ),
        timeFormatter: intraday
          ? (time: Time) => {
              if (typeof time !== "number") return String(time);
              return formatCandleTimestamp(time, chartTimeZone);
            }
          : undefined,
      },
    });

    // Volume Histogram Overlay on Pane 0 (bottom 18%)
    if (
      indicators.volume &&
      convertedCandles.some((c) => typeof c.volume === "number" && c.volume > 0)
    ) {
      const volSeries = chart.addSeries(HistogramSeries, {
        priceFormat: { type: "volume" },
        priceScaleId: "volume",
        lastValueVisible: false,
        priceLineVisible: false,
      });
      chart.priceScale("volume").applyOptions({
        scaleMargins: {
          top: 0.82,
          bottom: 0,
        },
      });
      volSeries.setData(
        convertedCandles.map((c) => ({
          time: c.time,
          value: c.volume,
          color:
            c.close >= c.open
              ? "rgba(34, 197, 94, 0.34)"
              : "rgba(239, 68, 68, 0.34)",
        }))
      );
      chart.priceScale("right").applyOptions({
        scaleMargins: {
          top: 0.08,
          bottom: 0.2,
        },
      });
    }

    let series: ISeriesApi<SeriesType>;

    if (chartStyle === "bars") {
      series = chart.addSeries(BarSeries, {
        upColor: "#22c55e",
        downColor: "#ef4444",
        thinBars: false,
      });
      series.setData(convertedCandles);
    } else if (chartStyle === "hollow") {
      series = chart.addSeries(CandlestickSeries, {
        upColor: "transparent",
        downColor: "#ef4444",
        borderVisible: true,
        borderUpColor: "#22c55e",
        borderDownColor: "#ef4444",
        wickUpColor: "#22c55e",
        wickDownColor: "#ef4444",
      });
      series.setData(convertedCandles);
    } else if (chartStyle === "area") {
      series = chart.addSeries(AreaSeries, {
        lineColor: "#38bdf8",
        topColor: "rgba(56, 189, 248, 0.30)",
        bottomColor: "rgba(56, 189, 248, 0.02)",
        lineWidth: 2,
      });
      series.setData(
        convertedCandles.map((c) => ({ time: c.time, value: c.close }))
      );
    } else if (chartStyle === "line") {
      series = chart.addSeries(LineSeries, {
        color: "#38bdf8",
        lineWidth: 2,
      });
      series.setData(
        convertedCandles.map((c) => ({ time: c.time, value: c.close }))
      );
    } else {
      series = chart.addSeries(CandlestickSeries, {
        upColor: "#22c55e",
        downColor: "#ef4444",
        borderVisible: false,
        wickUpColor: "#22c55e",
        wickDownColor: "#ef4444",
      });
      series.setData(convertedCandles);
    }

    // Price Overlay Indicators
    if (indicators.ema20 && indicatorOutputs.ema20.length > 0) {
      const s = chart.addSeries(LineSeries, {
        color: "#38bdf8",
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
      });
      s.setData(indicatorOutputs.ema20);
    }

    if (indicators.ema50 && indicatorOutputs.ema50.length > 0) {
      const s = chart.addSeries(LineSeries, {
        color: "#f59e0b",
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
      });
      s.setData(indicatorOutputs.ema50);
    }

    if (indicators.sma200 && indicatorOutputs.sma200.length > 0) {
      const s = chart.addSeries(LineSeries, {
        color: "#c084fc",
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
      });
      s.setData(indicatorOutputs.sma200);
    }

    if (indicators.bb && indicatorOutputs.bb.upper.length > 0) {
      const upperS = chart.addSeries(LineSeries, {
        color: "rgba(96, 165, 250, 0.8)",
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      upperS.setData(indicatorOutputs.bb.upper);

      const midS = chart.addSeries(LineSeries, {
        color: "rgba(148, 163, 184, 0.7)",
        lineWidth: 1,
        lineStyle: 2,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      midS.setData(indicatorOutputs.bb.middle);

      const lowerS = chart.addSeries(LineSeries, {
        color: "rgba(96, 165, 250, 0.8)",
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      lowerS.setData(indicatorOutputs.bb.lower);
    }

    if (indicators.vwap && indicatorOutputs.vwap.length > 0) {
      const s = chart.addSeries(LineSeries, {
        color: "#f472b6",
        lineWidth: 2,
        lineStyle: 1,
        priceLineVisible: false,
        lastValueVisible: true,
      });
      s.setData(indicatorOutputs.vwap);
    }

    // Separate RSI (14) Oscillator Sub-Pane (Pane 1)
    if (indicators.rsi && indicatorOutputs.rsi.length > 0) {
      const rsiSeries = chart.addSeries(
        LineSeries,
        {
          color: "#a855f7",
          lineWidth: 2,
          priceLineVisible: false,
          priceFormat: {
            type: "price",
            precision: 1,
            minMove: 0.1,
          },
        },
        1
      );
      rsiSeries.setData(indicatorOutputs.rsi);
      rsiSeries.createPriceLine({
        price: 70,
        color: "rgba(239, 68, 68, 0.55)",
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: "70",
      });
      rsiSeries.createPriceLine({
        price: 30,
        color: "rgba(34, 197, 94, 0.55)",
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: "30",
      });
      const panes = chart.panes();
      if (panes[1]) {
        panes[1].setHeight(115);
      }
    }

    seriesRef.current = series;
    latestRawCandleRef.current =
      candles.length > 0 ? candles[candles.length - 1] : null;

    chart.timeScale().fitContent();

    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setHoveredCandle(null);
        return;
      }
      const matched = candleByKey.get(String(param.time));
      if (matched) {
        setHoveredCandle(matched);
      }
    });

    return () => {
      seriesRef.current = null;
      try {
        chart.remove();
      } catch {
        // Ignore teardown if container already unmounted
      }
    };
  }, [
    effectiveMode,
    candles,
    convertedCandles,
    indicatorOutputs,
    indicators,
    chartStyle,
    intraday,
    chartTimeZone,
    convertible,
    currencySymbol,
    displayCurrency,
    theme,
  ]);

  const latestRaw = candles.length > 0 ? candles[candles.length - 1] : null;
  const activeCandle =
    hoveredCandle ||
    (latestRaw
      ? {
          time: latestRaw.time,
          open: latestRaw.open * currencyRate,
          high: latestRaw.high * currencyRate,
          low: latestRaw.low * currencyRate,
          close: latestRaw.close * currencyRate,
        }
      : null);

  const isQuickInterval = QUICK_INTERVALS.some((item) => item.id === interval);
  const extraIntervalMeta = !isQuickInterval
    ? ALL_INTERVALS.find((item) => item.id === interval)
    : null;

  const isQuickStyle =
    chartStyle === "bars" ||
    chartStyle === "candles" ||
    chartStyle === "area";

  const tradingViewSrc = `https://s.tradingview.com/widgetembed/?symbol=${encodeURIComponent(
    symbol
  )}&interval=D&theme=dark&style=1&timezone=Asia%2FKolkata&withdateranges=1&hide_side_toolbar=0&allow_symbol_change=1&details=1&hotlist=0&calendar=0`;

  return (
    <div
      ref={chartRootRef}
      className="w-full rounded-xl border border-slate-800 bg-[var(--mtk-inset)]"
    >
      <div
        ref={toolbarRef}
        className="flex flex-wrap items-center justify-between gap-3 rounded-t-xl border-b border-slate-800/90 bg-[var(--mtk-control)] px-4 py-2.5"
      >
        <div className="flex flex-wrap items-center gap-2">
          {!hideTradingView && (
            <button
              type="button"
              onClick={() => setActiveMode("tradingview")}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                effectiveMode === "tradingview"
                  ? "bg-cyan-400 text-slate-950"
                  : "border border-slate-800 bg-[var(--mtk-inset)] text-slate-300 hover:border-cyan-400/60"
              }`}
            >
              TradingView
            </button>
          )}

          <button
            type="button"
            onClick={() => setActiveMode("converted")}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              effectiveMode === "converted"
                ? "bg-emerald-400 text-slate-950"
                : "border border-slate-800 bg-[var(--mtk-inset)] text-slate-300 hover:border-emerald-400/60"
            }`}
          >
            {convertible
              ? `Candles (${currencySymbol ? `${currencySymbol} ` : ""}${displayCurrency})`
              : "Candlestick Chart"}
          </button>

          {effectiveMode === "converted" && (
            <>
              <span className="hidden h-5 w-px bg-slate-700/80 sm:inline-block" />

              {/* TradingView-style Interval Selector: 1m | 30m | 1h | D + chevron */}
              <div className="relative flex items-center gap-0.5 rounded-lg border border-slate-800/80 bg-[var(--mtk-inset)] px-1 py-0.5">
                {QUICK_INTERVALS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setInterval(item.id);
                      setIntervalMenuOpen(false);
                    }}
                    className={`rounded-md px-2 py-1 text-xs font-semibold transition ${
                      interval === item.id
                        ? "bg-slate-700/90 text-white shadow-sm"
                        : "text-slate-300 hover:bg-slate-800/70 hover:text-white"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}

                {extraIntervalMeta && (
                  <button
                    type="button"
                    onClick={() => setIntervalMenuOpen((prev) => !prev)}
                    className="rounded-md bg-slate-700/90 px-2 py-1 text-xs font-semibold text-white shadow-sm"
                  >
                    {extraIntervalMeta.shortLabel}
                  </button>
                )}

                <button
                  type="button"
                  aria-label="More chart intervals"
                  onClick={() => {
                    setIntervalMenuOpen((prev) => !prev);
                    setStyleMenuOpen(false);
                  }}
                  className={`rounded-md p-1 text-slate-400 transition hover:bg-slate-800/70 hover:text-white ${
                    intervalMenuOpen ? "bg-slate-800 text-white" : ""
                  }`}
                >
                  <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5">
                    <path
                      d="M4 6l4 4 4-4"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>

                {intervalMenuOpen && (
                  <div className="absolute left-0 top-full z-40 mt-1.5 w-40 rounded-lg border border-blue-400/30 bg-[#061025]/95 p-1.5 shadow-2xl backdrop-blur-md">
                    <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      Intraday
                    </div>
                    {ALL_INTERVALS.filter((i) => i.group === "intraday").map(
                      (item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setInterval(item.id);
                            setIntervalMenuOpen(false);
                          }}
                          className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition ${
                            interval === item.id
                              ? "bg-slate-700/80 font-semibold text-white"
                              : "text-slate-300 hover:bg-slate-800 hover:text-white"
                          }`}
                        >
                          <span>{item.fullLabel}</span>
                          <span className="text-[11px] text-slate-400">
                            {item.shortLabel}
                          </span>
                        </button>
                      )
                    )}
                    <div className="my-1 border-t border-slate-800" />
                    <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      Days / Weeks
                    </div>
                    {ALL_INTERVALS.filter((i) => i.group === "higher").map(
                      (item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setInterval(item.id);
                            setIntervalMenuOpen(false);
                          }}
                          className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition ${
                            interval === item.id
                              ? "bg-slate-700/80 font-semibold text-white"
                              : "text-slate-300 hover:bg-slate-800 hover:text-white"
                          }`}
                        >
                          <span>{item.fullLabel}</span>
                          <span className="text-[11px] text-slate-400">
                            {item.shortLabel}
                          </span>
                        </button>
                      )
                    )}
                  </div>
                )}
              </div>

              <span className="hidden h-5 w-px bg-slate-700/80 sm:inline-block" />

              {/* TradingView-style Chart Type Selector: Bars | Candles | Area + chevron */}
              <div className="relative flex items-center gap-0.5 rounded-lg border border-slate-800/80 bg-[var(--mtk-inset)] px-1 py-0.5">
                {(["bars", "candles", "area"] as ChartStyle[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    title={
                      st === "bars"
                        ? "Bars"
                        : st === "candles"
                          ? "Candles"
                          : "Area"
                    }
                    aria-label={
                      st === "bars"
                        ? "Bars chart"
                        : st === "candles"
                          ? "Candlestick chart"
                          : "Area chart"
                    }
                    onClick={() => {
                      setChartStyle(st);
                      setStyleMenuOpen(false);
                    }}
                    className={`rounded-md p-1.5 transition ${
                      chartStyle === st
                        ? "bg-slate-700/90 text-white shadow-sm"
                        : "text-slate-400 hover:bg-slate-800/70 hover:text-white"
                    }`}
                  >
                    <ChartStyleIcon styleType={st} />
                  </button>
                ))}

                {!isQuickStyle && (
                  <button
                    type="button"
                    title={
                      CHART_STYLE_OPTIONS.find((o) => o.id === chartStyle)
                        ?.label
                    }
                    onClick={() => setStyleMenuOpen((prev) => !prev)}
                    className="rounded-md bg-slate-700/90 p-1.5 text-white shadow-sm"
                  >
                    <ChartStyleIcon styleType={chartStyle} />
                  </button>
                )}

                <button
                  type="button"
                  aria-label="More chart styles"
                  onClick={() => {
                    setStyleMenuOpen((prev) => !prev);
                    setIntervalMenuOpen(false);
                    setIndicatorsMenuOpen(false);
                  }}
                  className={`rounded-md p-1 text-slate-400 transition hover:bg-slate-800/70 hover:text-white ${
                    styleMenuOpen ? "bg-slate-800 text-white" : ""
                  }`}
                >
                  <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5">
                    <path
                      d="M4 6l4 4 4-4"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>

                {styleMenuOpen && (
                  <div className="absolute left-0 top-full z-40 mt-1.5 w-44 rounded-lg border border-blue-400/30 bg-[#061025]/95 p-1.5 shadow-2xl backdrop-blur-md">
                    {CHART_STYLE_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setChartStyle(opt.id);
                          setStyleMenuOpen(false);
                        }}
                        className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-xs transition ${
                          chartStyle === opt.id
                            ? "bg-slate-700/80 font-semibold text-white"
                            : "text-slate-300 hover:bg-slate-800 hover:text-white"
                        }`}
                      >
                        <ChartStyleIcon styleType={opt.id} />
                        <span>{opt.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <span className="hidden h-5 w-px bg-slate-700/80 sm:inline-block" />

              {/* Technical Indicators Dropdown: Volume, EMA 20/50, SMA 200, BB, VWAP, RSI */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setIndicatorsMenuOpen((prev) => !prev);
                    setIntervalMenuOpen(false);
                    setStyleMenuOpen(false);
                  }}
                  className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                    indicatorsMenuOpen
                      ? "border-cyan-400/70 bg-slate-800 text-white"
                      : "border-slate-800/80 bg-[var(--mtk-inset)] text-slate-300 hover:border-slate-700 hover:text-white"
                  }`}
                >
                  <svg
                    viewBox="0 0 20 20"
                    fill="none"
                    className="h-3.5 w-3.5 text-cyan-300"
                    aria-hidden="true"
                  >
                    <path
                      d="M3 14.5L7.5 8.5L11.5 11.5L17 4.5"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M3 16.5h14"
                      stroke="currentColor"
                      strokeWidth="1.3"
                      strokeLinecap="round"
                      strokeOpacity="0.45"
                    />
                  </svg>
                  <span>Indicators</span>
                  {Object.values(indicators).filter(Boolean).length > 0 && (
                    <span className="rounded bg-cyan-500/20 px-1.5 py-0.2 text-[10px] font-bold text-cyan-300">
                      {Object.values(indicators).filter(Boolean).length}
                    </span>
                  )}
                </button>

                {indicatorsMenuOpen && (
                  <div className="absolute left-0 top-full z-40 mt-1.5 w-64 rounded-lg border border-blue-400/30 bg-[#061025]/95 p-2 shadow-2xl backdrop-blur-md">
                    <div className="mb-1 flex items-center justify-between px-2 py-1">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        Technical Overlays &amp; Volume
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setIndicators({
                            volume: false,
                            ema20: false,
                            ema50: false,
                            sma200: false,
                            bb: false,
                            vwap: false,
                            rsi: false,
                          })
                        }
                        className="text-[10px] font-semibold text-slate-400 hover:text-rose-300"
                      >
                        Clear All
                      </button>
                    </div>
                    {INDICATOR_OPTIONS.map((opt) => {
                      const active = indicators[opt.key];
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() =>
                            setIndicators((prev) => ({
                              ...prev,
                              [opt.key]: !prev[opt.key],
                            }))
                          }
                          className={`mt-0.5 flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left transition ${
                            active
                              ? "bg-slate-800/90 text-white"
                              : "text-slate-300 hover:bg-slate-800/60"
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`h-2 w-2 rounded-full ${opt.dotColor}`}
                            />
                            <div>
                              <span className="block text-xs font-semibold">
                                {opt.label}
                              </span>
                              <span className="block text-[10px] text-slate-400">
                                {opt.desc}
                              </span>
                            </div>
                          </div>
                          <span
                            className={`text-xs font-bold ${
                              active ? "text-emerald-400" : "text-slate-600"
                            }`}
                          >
                            {active ? "✓" : ""}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}

          {effectiveMode === "converted" && chartSource && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
                chartSource === "Angel One SmartAPI"
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : "border-slate-700 bg-[var(--mtk-inset)] text-slate-400"
              }`}
            >
              {chartSource === "Angel One SmartAPI" && (
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              )}
              {chartSource}
            </span>
          )}
        </div>

        {effectiveMode === "converted" ? (
          <div className="flex flex-wrap items-center gap-3">
            {activeCandle && (
              <div className="hidden flex-wrap items-center gap-2.5 text-xs text-slate-300 xl:flex">
                <span className="text-slate-400">
                  {formatCandleTimestamp(activeCandle.time, chartTimeZone)}
                </span>
                <span>
                  O:{" "}
                  {formatConvertedPrice(
                    activeCandle.open,
                    currencySymbol,
                    displayCurrency,
                    convertible
                  )}
                </span>
                <span>
                  H:{" "}
                  {formatConvertedPrice(
                    activeCandle.high,
                    currencySymbol,
                    displayCurrency,
                    convertible
                  )}
                </span>
                <span>
                  L:{" "}
                  {formatConvertedPrice(
                    activeCandle.low,
                    currencySymbol,
                    displayCurrency,
                    convertible
                  )}
                </span>
                <span className="font-semibold text-emerald-300">
                  C:{" "}
                  {formatConvertedPrice(
                    activeCandle.close,
                    currencySymbol,
                    displayCurrency,
                    convertible
                  )}
                </span>
              </div>
            )}

            <div className="flex gap-1">
              {RANGES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setRange(item.id);
                    if (intraday) setInterval("1d");
                  }}
                  className={`rounded px-2.5 py-1 text-xs font-semibold transition ${
                    !intraday && range === item.id
                      ? "bg-emerald-400/20 text-emerald-300"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <span className="text-xs text-slate-400">
            TradingView chart (switch to{" "}
            {convertible ? "Converted" : "Candles"} anytime)
          </span>
        )}
      </div>

      {effectiveMode === "tradingview" && !hideTradingView ? (
        <div
          key="tradingview-panel"
          className="w-full overflow-hidden rounded-b-xl"
        >
          <iframe
            key={symbol}
            src={tradingViewSrc}
            title={`${symbol} interactive chart`}
            loading="lazy"
            className="h-[500px] w-full border-0"
            allowFullScreen
            referrerPolicy="no-referrer-when-downgrade"
            sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
          />
        </div>
      ) : (
        <div
          key="lightweight-panel"
          className={`relative w-full overflow-hidden p-2 ${
            indicators.rsi ? "h-[570px]" : "h-[480px]"
          }`}
        >
          {/* Floating Live Indicator Readout Bar */}
          {activeCandle && (
            <div className="pointer-events-none absolute left-4 top-3 z-20 flex flex-wrap items-center gap-2 text-[11px] font-semibold">
              {indicators.volume &&
                indicatorOutputs.volMap.has(String(activeCandle.time)) && (
                  <span className="rounded bg-slate-900/80 px-2 py-0.5 text-emerald-300 backdrop-blur-sm">
                    Vol:{" "}
                    {Math.round(
                      indicatorOutputs.volMap.get(String(activeCandle.time))!
                    ).toLocaleString(
                      symbol.toUpperCase().startsWith("NSE:") ? "en-IN" : "en-US"
                    )}
                  </span>
                )}
              {indicators.ema20 &&
                indicatorOutputs.ema20Map.has(String(activeCandle.time)) && (
                  <span className="rounded bg-slate-900/80 px-2 py-0.5 text-cyan-300 backdrop-blur-sm">
                    EMA20:{" "}
                    {formatConvertedPrice(
                      indicatorOutputs.ema20Map.get(String(activeCandle.time))!,
                      currencySymbol,
                      displayCurrency,
                      convertible
                    )}
                  </span>
                )}
              {indicators.ema50 &&
                indicatorOutputs.ema50Map.has(String(activeCandle.time)) && (
                  <span className="rounded bg-slate-900/80 px-2 py-0.5 text-amber-300 backdrop-blur-sm">
                    EMA50:{" "}
                    {formatConvertedPrice(
                      indicatorOutputs.ema50Map.get(String(activeCandle.time))!,
                      currencySymbol,
                      displayCurrency,
                      convertible
                    )}
                  </span>
                )}
              {indicators.sma200 &&
                indicatorOutputs.sma200Map.has(String(activeCandle.time)) && (
                  <span className="rounded bg-slate-900/80 px-2 py-0.5 text-purple-300 backdrop-blur-sm">
                    SMA200:{" "}
                    {formatConvertedPrice(
                      indicatorOutputs.sma200Map.get(String(activeCandle.time))!,
                      currencySymbol,
                      displayCurrency,
                      convertible
                    )}
                  </span>
                )}
              {indicators.vwap &&
                indicatorOutputs.vwapMap.has(String(activeCandle.time)) && (
                  <span className="rounded bg-slate-900/80 px-2 py-0.5 text-pink-300 backdrop-blur-sm">
                    VWAP:{" "}
                    {formatConvertedPrice(
                      indicatorOutputs.vwapMap.get(String(activeCandle.time))!,
                      currencySymbol,
                      displayCurrency,
                      convertible
                    )}
                  </span>
                )}
              {indicators.rsi &&
                indicatorOutputs.rsiMap.has(String(activeCandle.time)) && (
                  <span className="rounded bg-slate-900/80 px-2 py-0.5 text-violet-300 backdrop-blur-sm">
                    RSI(14):{" "}
                    {indicatorOutputs.rsiMap
                      .get(String(activeCandle.time))!
                      .toFixed(1)}
                  </span>
                )}
            </div>
          )}

          <div
            ref={lwContainerRef}
            className={`w-full ${indicators.rsi ? "h-[550px]" : "h-[460px]"}`}
          />

          {chartLoading && (
            <div className="absolute inset-0 flex items-center justify-center bg-[var(--mtk-inset)]/90 text-sm text-slate-300">
              Loading {displayCurrency} {chartStyle} chart...
            </div>
          )}

          {!chartLoading && chartError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[var(--mtk-inset)]/95 text-center">
              <p className="text-sm text-red-400">{chartError}</p>
              {hideTradingView ? (
                <button
                  type="button"
                  onClick={() => setRetryTick((prev) => prev + 1)}
                  className="rounded-lg border border-emerald-500/50 px-4 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-400 hover:text-slate-950"
                >
                  Retry Chart
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setActiveMode("tradingview")}
                  className="rounded-lg border border-cyan-500/50 px-4 py-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-400 hover:text-slate-950"
                >
                  Switch to TradingView
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Performance Summary Panel only renders on our own charts (India NSE & Candles view)
          so the numbers below always match the chart candles above 100% */}
      {effectiveMode === "converted" && (
        <ChartPerformancePanel
          symbol={symbol}
          performance={performance}
          loading={perfLoading}
          tickDirection={tickDirection}
          lastUpdated={lastUpdated}
          currencyRate={currencyRate}
          currencySymbol={currencySymbol}
          displayCurrency={displayCurrency}
          convertible={convertible}
          infoOpen={perfInfoOpen}
          onToggleInfo={() => setPerfInfoOpen((prev) => !prev)}
        />
      )}
    </div>
  );
}

function formatPerfPrice(
  value: number | null | undefined,
  currencyRate: number,
  currencySymbol: string,
  displayCurrency: string,
  convertible: boolean
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return formatConvertedPrice(
    value * currencyRate,
    currencySymbol,
    displayCurrency,
    convertible
  );
}

function formatPerfVolume(volume: number | null | undefined, isNse: boolean): string {
  if (volume === null || volume === undefined || !Number.isFinite(volume) || volume <= 0) {
    return "—";
  }
  if (volume >= 1_000_000_000) {
    return `${(volume / 1_000_000_000).toFixed(2)}B`;
  }
  return Math.round(volume).toLocaleString(isNse ? "en-IN" : "en-US");
}

function computeRangePercent(
  low: number | null | undefined,
  high: number | null | undefined,
  current: number | null | undefined
): number {
  if (
    low === null ||
    low === undefined ||
    high === null ||
    high === undefined ||
    current === null ||
    current === undefined ||
    high <= low
  ) {
    return 50;
  }
  return Math.max(2, Math.min(98, ((current - low) / (high - low)) * 100));
}

function PerformanceRangeBar({
  lowLabel,
  highLabel,
  low,
  high,
  current,
  tickDirection,
  currencyRate,
  currencySymbol,
  displayCurrency,
  convertible,
  className = "",
}: {
  lowLabel: string;
  highLabel: string;
  low: number | null | undefined;
  high: number | null | undefined;
  current: number | null | undefined;
  tickDirection: "up" | "down" | null;
  currencyRate: number;
  currencySymbol: string;
  displayCurrency: string;
  convertible: boolean;
  className?: string;
}) {
  const hasRange =
    low !== null &&
    low !== undefined &&
    high !== null &&
    high !== undefined &&
    high > low;
  const pct = computeRangePercent(low, high, current);
  const currentFormatted = formatPerfPrice(
    current,
    currencyRate,
    currencySymbol,
    displayCurrency,
    convertible
  );

  const labelPositionStyle =
    pct < 12
      ? { left: "0%" }
      : pct > 88
        ? { right: "0%" }
        : { left: `${pct}%`, transform: "translateX(-50%)" };

  return (
    <div className={className}>
      <div className="flex items-end justify-between gap-4">
        <div>
          <p className="text-xs text-slate-400">{lowLabel}</p>
          <p className="mt-1 text-base font-bold tabular-nums text-white">
            {formatPerfPrice(
              low,
              currencyRate,
              currencySymbol,
              displayCurrency,
              convertible
            )}
          </p>
        </div>
        <div className="text-right">
          <p className="text-xs text-slate-400">{highLabel}</p>
          <p className="mt-1 text-base font-bold tabular-nums text-white">
            {formatPerfPrice(
              high,
              currencyRate,
              currencySymbol,
              displayCurrency,
              convertible
            )}
          </p>
        </div>
      </div>

      <div className="relative mt-2.5">
        <div className="h-1 w-full overflow-hidden rounded-full bg-slate-700/80">
          {hasRange && (
            <div
              className="h-full rounded-full bg-gradient-to-r from-cyan-400/60 to-emerald-400/90 transition-all duration-500 ease-out"
              style={{ width: `${pct}%` }}
            />
          )}
        </div>

        {hasRange && (
          <div className="relative h-8">
            <div
              className="absolute top-1 -translate-x-1/2 transition-all duration-500 ease-out"
              style={{ left: `${pct}%` }}
            >
              <svg
                viewBox="0 0 12 8"
                className="h-2.5 w-3 text-white"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M6 0L12 8H0L6 0Z" />
              </svg>
            </div>

            {current !== null && current !== undefined && (
              <span
                className={`absolute top-4 whitespace-nowrap text-xs font-semibold tabular-nums transition-all duration-500 ease-out ${
                  tickDirection === "up"
                    ? "text-emerald-300"
                    : tickDirection === "down"
                      ? "text-red-300"
                      : "text-slate-200"
                }`}
                style={labelPositionStyle}
              >
                {currentFormatted}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ChartPerformancePanel({
  symbol,
  performance,
  loading,
  tickDirection,
  lastUpdated,
  currencyRate,
  currencySymbol,
  displayCurrency,
  convertible,
  infoOpen,
  onToggleInfo,
}: {
  symbol: string;
  performance: ChartPerformance | null;
  loading: boolean;
  tickDirection: "up" | "down" | null;
  lastUpdated: string;
  currencyRate: number;
  currencySymbol: string;
  displayCurrency: string;
  convertible: boolean;
  infoOpen: boolean;
  onToggleInfo: () => void;
}) {
  const isNse = symbol.toUpperCase().startsWith("NSE:");
  const nseClosed = isNse && !isNseMarketOpenIst();

  const hasCircuits =
    performance?.lowerCircuit !== null &&
    performance?.lowerCircuit !== undefined &&
    performance.lowerCircuit > 0 &&
    performance?.upperCircuit !== null &&
    performance?.upperCircuit !== undefined &&
    performance.upperCircuit > 0;

  const dayChange =
    performance?.currentPrice !== null &&
    performance?.currentPrice !== undefined &&
    performance?.prevClose !== null &&
    performance?.prevClose !== undefined &&
    performance.prevClose > 0
      ? performance.currentPrice - performance.prevClose
      : null;

  const dayChangePct =
    dayChange !== null && performance?.prevClose
      ? (dayChange / performance.prevClose) * 100
      : null;

  const daySpread =
    performance?.todayHigh !== null &&
    performance?.todayHigh !== undefined &&
    performance?.todayLow !== null &&
    performance?.todayLow !== undefined
      ? Math.max(0, performance.todayHigh - performance.todayLow)
      : null;

  return (
    <div className="rounded-b-xl border-t border-slate-800/90 bg-[var(--mtk-card)] px-5 py-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex items-center gap-2">
          <h4 className="text-lg font-bold tracking-tight text-white">
            Performance
          </h4>
          <button
            type="button"
            onClick={onToggleInfo}
            aria-label="About Performance metrics"
            className="flex h-5 w-5 items-center justify-center rounded-full border border-slate-600 text-[11px] font-semibold text-slate-400 transition hover:border-slate-400 hover:text-white"
          >
            i
          </button>

          {infoOpen && (
            <div className="absolute left-0 top-full z-30 mt-2 w-72 rounded-lg border border-slate-700 bg-slate-900 p-3 text-xs leading-relaxed text-slate-300 shadow-2xl">
              White triangle (▲) marks where the live price sits between{" "}
              <strong className="text-white">Today&apos;s Low/High</strong> and{" "}
              <strong className="text-white">52 Week Low/High</strong>. Refreshes
              live automatically every few seconds during active trading hours.
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {nseClosed ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[10px] font-semibold text-amber-300">
              NSE Closed · Opens 09:15 IST
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-300">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              LIVE{lastUpdated ? ` · ${lastUpdated}` : ""}
            </span>
          )}

          {performance?.source ? (
            <span className="text-[11px] text-slate-500">
              {performance.source}
            </span>
          ) : loading ? (
            <span className="text-[11px] text-slate-500">Updating...</span>
          ) : null}
        </div>
      </div>

      {/* Today's Low / High Range Bar */}
      <PerformanceRangeBar
        lowLabel="Today's Low"
        highLabel="Today's High"
        low={performance?.todayLow}
        high={performance?.todayHigh}
        current={performance?.currentPrice}
        tickDirection={tickDirection}
        currencyRate={currencyRate}
        currencySymbol={currencySymbol}
        displayCurrency={displayCurrency}
        convertible={convertible}
        className="mb-3"
      />

      {/* 52 Week Low / High Range Bar */}
      <PerformanceRangeBar
        lowLabel="52 Week Low"
        highLabel="52 Week High"
        low={performance?.week52Low}
        high={performance?.week52High}
        current={performance?.currentPrice}
        tickDirection={tickDirection}
        currencyRate={currencyRate}
        currencySymbol={currencySymbol}
        displayCurrency={displayCurrency}
        convertible={convertible}
        className="mb-5 border-b border-slate-800/80 pb-3"
      />

      {/* Key Metrics Grid: Open | Prev. Close | Volume + Circuits / VWAP */}
      <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
        <div>
          <p className="text-xs text-slate-400">Open</p>
          <p className="mt-1 text-base font-bold tabular-nums text-white">
            {formatPerfPrice(
              performance?.open,
              currencyRate,
              currencySymbol,
              displayCurrency,
              convertible
            )}
          </p>
        </div>

        <div>
          <p className="text-xs text-slate-400">Prev. Close</p>
          <p className="mt-1 text-base font-bold tabular-nums text-white">
            {formatPerfPrice(
              performance?.prevClose,
              currencyRate,
              currencySymbol,
              displayCurrency,
              convertible
            )}
          </p>
        </div>

        <div>
          <p className="text-xs text-slate-400">Volume</p>
          <p className="mt-1 text-base font-bold tabular-nums text-white">
            {formatPerfVolume(performance?.volume, isNse)}
          </p>
        </div>

        {hasCircuits ? (
          <>
            <div>
              <p className="text-xs text-slate-400">Lower circuit</p>
              <p className="mt-1 text-base font-bold tabular-nums text-white">
                {formatPerfPrice(
                  performance?.lowerCircuit,
                  currencyRate,
                  currencySymbol,
                  displayCurrency,
                  convertible
                )}
              </p>
            </div>

            <div>
              <p className="text-xs text-slate-400">Upper circuit</p>
              <p className="mt-1 text-base font-bold tabular-nums text-white">
                {formatPerfPrice(
                  performance?.upperCircuit,
                  currencyRate,
                  currencySymbol,
                  displayCurrency,
                  convertible
                )}
              </p>
            </div>
          </>
        ) : (
          <>
            <div>
              <p className="text-xs text-slate-400">Day Change</p>
              <p
                className={`mt-1 text-base font-bold tabular-nums ${
                  dayChange === null
                    ? "text-white"
                    : dayChange >= 0
                      ? "text-emerald-400"
                      : "text-red-400"
                }`}
              >
                {dayChange === null
                  ? "—"
                  : `${dayChange >= 0 ? "+" : "-"}${formatConvertedPrice(
                      Math.abs(dayChange) * currencyRate,
                      currencySymbol,
                      displayCurrency,
                      convertible
                    )}${
                      dayChangePct !== null
                        ? ` (${dayChangePct >= 0 ? "+" : ""}${dayChangePct.toFixed(2)}%)`
                        : ""
                    }`}
              </p>
            </div>

            <div>
              <p className="text-xs text-slate-400">Day Range</p>
              <p className="mt-1 text-base font-bold tabular-nums text-white">
                {formatPerfPrice(
                  daySpread,
                  currencyRate,
                  currencySymbol,
                  displayCurrency,
                  convertible
                )}
              </p>
            </div>
          </>
        )}

        <div>
          <p className="text-xs text-slate-400">
            {performance?.vwapIsOfficial ? "VWAP" : "Day Avg"}
          </p>
          <p className="mt-1 text-base font-bold tabular-nums text-white">
            {formatPerfPrice(
              performance?.vwap,
              currencyRate,
              currencySymbol,
              displayCurrency,
              convertible
            )}
          </p>
        </div>
      </div>
    </div>
  );
}

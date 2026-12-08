"use client";

import { CandlestickSeries, createChart } from "lightweight-charts";
import { useEffect, useRef, useState } from "react";

type StockChartProps = {
  symbol?: string;
  displayCurrency?: string;
  currencyRate?: number;
  currencySymbol?: string;
  convertible?: boolean;
};

type Candle = {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
};

const RANGES = [
  { id: "1mo", label: "1M" },
  { id: "3mo", label: "3M" },
  { id: "6mo", label: "6M" },
  { id: "1y", label: "1Y" },
] as const;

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
  const prefix =
    !currencySymbol
      ? ""
      : currencySymbol.length > 2
        ? `${currencySymbol} `
        : currencySymbol;

  return `${prefix}${value.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export default function StockChart({
  symbol = "NASDAQ:AAPL",
  displayCurrency = "USD",
  currencyRate = 1,
  currencySymbol = "$",
  convertible = true,
}: StockChartProps) {
  const tvContainerRef = useRef<HTMLDivElement>(null);
  const lwContainerRef = useRef<HTMLDivElement>(null);

  const [userMode, setUserMode] = useState<{
    currency: string;
    mode: "tradingview" | "converted";
  } | null>(null);
  const [range, setRange] = useState<"1mo" | "3mo" | "6mo" | "1y">("6mo");
  const [candles, setCandles] = useState<Candle[]>([]);
  const [chartLoading, setChartLoading] = useState(false);
  const [chartError, setChartError] = useState("");
  const [hoveredCandle, setHoveredCandle] = useState<Candle | null>(null);

  const activeMode: "tradingview" | "converted" =
    userMode && userMode.currency === displayCurrency
      ? userMode.mode
      : convertible && displayCurrency !== "USD"
        ? "converted"
        : "tradingview";

  // Mount TradingView iframe when in TradingView mode
  useEffect(() => {
    if (activeMode !== "tradingview") return;

    const container = tvContainerRef.current;
    if (!container) return;

    container.innerHTML = "";

    const iframe = document.createElement("iframe");
    iframe.src = `https://s.tradingview.com/widgetembed/?symbol=${encodeURIComponent(
      symbol
    )}&interval=D&theme=dark&style=1&timezone=Asia%2FKolkata&withdateranges=1&hide_side_toolbar=0&allow_symbol_change=1&details=1&hotlist=0&calendar=0`;
    iframe.title = `${symbol} interactive chart`;
    iframe.width = "100%";
    iframe.height = "500";
    iframe.frameBorder = "0";
    iframe.allowFullscreen = true;
    iframe.referrerPolicy = "no-referrer-when-downgrade";
    iframe.setAttribute(
      "sandbox",
      "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
    );

    container.appendChild(iframe);

    return () => {
      container.innerHTML = "";
    };
  }, [symbol, activeMode]);

  // Fetch historical OHLC candles when in Converted currency mode
  useEffect(() => {
    if (activeMode !== "converted") return;

    const controller = new AbortController();
    let cancelled = false;

    async function loadCandles() {
      setChartLoading(true);
      setChartError("");

      try {
        const response = await fetch(
          `/api/chart?symbol=${encodeURIComponent(symbol)}&range=${range}`,
          { signal: controller.signal }
        );
        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.error || "Unable to load chart candles.");
        }

        if (!cancelled) {
          setCandles(Array.isArray(data.candles) ? data.candles : []);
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
        }
      }
    }

    void loadCandles();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [symbol, range, activeMode]);

  // Render Lightweight Charts candlestick series in the selected currency
  useEffect(() => {
    if (activeMode !== "converted" || candles.length === 0) return;

    const container = lwContainerRef.current;
    if (!container) return;

    const convertedCandles = candles.map((c) => ({
      time: c.time,
      open: c.open * currencyRate,
      high: c.high * currencyRate,
      low: c.low * currencyRate,
      close: c.close * currencyRate,
    }));

    const chart = createChart(container, {
      autoSize: true,
      height: 460,
      layout: {
        background: { color: "#07111f" },
        textColor: "#cbd5e1",
      },
      grid: {
        vertLines: { color: "#1e293b" },
        horzLines: { color: "#1e293b" },
      },
      rightPriceScale: {
        borderColor: "#334155",
      },
      timeScale: {
        borderColor: "#334155",
      },
      localization: {
        priceFormatter: (price: number) =>
          formatConvertedPrice(
            price,
            currencySymbol,
            displayCurrency,
            convertible
          ),
      },
    });

    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#22c55e",
      downColor: "#ef4444",
      borderVisible: false,
      wickUpColor: "#22c55e",
      wickDownColor: "#ef4444",
    });

    series.setData(convertedCandles);
    chart.timeScale().fitContent();

    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setHoveredCandle(null);
        return;
      }
      const point = param.seriesData.get(series) as
        | { open?: number; high?: number; low?: number; close?: number }
        | undefined;
      if (
        point &&
        typeof point.open === "number" &&
        typeof point.high === "number" &&
        typeof point.low === "number" &&
        typeof point.close === "number"
      ) {
        setHoveredCandle({
          time: String(param.time),
          open: point.open,
          high: point.high,
          low: point.low,
          close: point.close,
        });
      }
    });

    return () => {
      chart.remove();
    };
  }, [
    activeMode,
    candles,
    convertible,
    currencyRate,
    currencySymbol,
    displayCurrency,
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

  return (
    <div className="w-full overflow-hidden rounded-xl border border-slate-700 bg-[#07111f]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-[#0c1a28] px-4 py-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setUserMode({ currency: displayCurrency, mode: "tradingview" })
            }
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              activeMode === "tradingview"
                ? "bg-cyan-400 text-slate-950"
                : "border border-slate-700 bg-[#07111f] text-slate-300 hover:border-cyan-400/60"
            }`}
          >
            TradingView
          </button>

          <button
            type="button"
            onClick={() =>
              setUserMode({ currency: displayCurrency, mode: "converted" })
            }
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              activeMode === "converted"
                ? "bg-emerald-400 text-slate-950"
                : "border border-slate-700 bg-[#07111f] text-slate-300 hover:border-emerald-400/60"
            }`}
          >
            {convertible
              ? `Converted (${currencySymbol} ${displayCurrency})`
              : "Candles"}
          </button>
        </div>

        {activeMode === "converted" ? (
          <div className="flex flex-wrap items-center gap-3">
            {activeCandle && (
              <div className="hidden flex-wrap items-center gap-2.5 text-xs text-slate-300 lg:flex">
                <span className="text-slate-400">{activeCandle.time}</span>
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
                  onClick={() => setRange(item.id)}
                  className={`rounded px-2.5 py-1 text-xs font-semibold transition ${
                    range === item.id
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

      {activeMode === "tradingview" ? (
        <div ref={tvContainerRef} className="w-full" />
      ) : (
        <div className="relative min-h-[460px] w-full p-2">
          {chartLoading && (
            <div className="flex h-[460px] items-center justify-center text-sm text-slate-400">
              Loading {displayCurrency} candlestick chart...
            </div>
          )}

          {!chartLoading && chartError && (
            <div className="flex h-[460px] flex-col items-center justify-center gap-3 text-center">
              <p className="text-sm text-red-400">{chartError}</p>
              <button
                type="button"
                onClick={() =>
                  setUserMode({ currency: displayCurrency, mode: "tradingview" })
                }
                className="rounded-lg border border-cyan-500/50 px-4 py-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-400 hover:text-slate-950"
              >
                Switch to TradingView
              </button>
            </div>
          )}

          {!chartLoading && !chartError && (
            <div ref={lwContainerRef} className="h-[460px] w-full" />
          )}
        </div>
      )}
    </div>
  );
}

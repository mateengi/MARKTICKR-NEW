"use client";

import MarktickrLogo from "@/components/MarktickrLogo";
import RgbCard from "@/components/RgbCard";
import StockChart from "@/components/StockChart";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

type LiveQuoteRow = {
  id: string;
  symbol: string;
  name: string;
  chartSymbol: string;
  priceText: string;
  pct: number;
  market: "US" | "INDIA" | "CRYPTO";
};

const FALLBACK_TAPE: LiveQuoteRow[] = [
  {
    id: "us-nvda",
    symbol: "NVDA",
    name: "NVIDIA Corp",
    chartSymbol: "NASDAQ:NVDA",
    priceText: "$183.40",
    pct: 2.14,
    market: "US",
  },
  {
    id: "in-reliance",
    symbol: "RELIANCE",
    name: "Reliance Industries",
    chartSymbol: "NSE:RELIANCE",
    priceText: "₹1,324.90",
    pct: 1.08,
    market: "INDIA",
  },
  {
    id: "us-aapl",
    symbol: "AAPL",
    name: "Apple Inc",
    chartSymbol: "NASDAQ:AAPL",
    priceText: "$252.80",
    pct: 0.74,
    market: "US",
  },
  {
    id: "cr-btc",
    symbol: "BTC",
    name: "Bitcoin",
    chartSymbol: "BINANCE:BTCUSDT",
    priceText: "$97,420.00",
    pct: 3.12,
    market: "CRYPTO",
  },
  {
    id: "in-tcs",
    symbol: "TCS",
    name: "Tata Consultancy",
    chartSymbol: "NSE:TCS",
    priceText: "₹3,640.50",
    pct: -0.45,
    market: "INDIA",
  },
  {
    id: "us-msft",
    symbol: "MSFT",
    name: "Microsoft Corp",
    chartSymbol: "NASDAQ:MSFT",
    priceText: "$424.15",
    pct: 1.29,
    market: "US",
  },
  {
    id: "in-hdfc",
    symbol: "HDFCBANK",
    name: "HDFC Bank",
    chartSymbol: "NSE:HDFCBANK",
    priceText: "₹1,765.00",
    pct: 0.92,
    market: "INDIA",
  },
  {
    id: "cr-eth",
    symbol: "ETH",
    name: "Ethereum",
    chartSymbol: "BINANCE:ETHUSDT",
    priceText: "$3,380.40",
    pct: -0.84,
    market: "CRYPTO",
  },
];

const DRAWING_TOOLS = [
  { id: "crosshair", label: "Crosshair", icon: "+" },
  { id: "trend", label: "Trend Line", icon: "╱" },
  { id: "fib", label: "Fib Retracement", icon: "☰" },
  { id: "brush", label: "Brush", icon: "✎" },
  { id: "text", label: "Annotation", icon: "T" },
  { id: "measure", label: "Price Range", icon: "⇅" },
  { id: "magnet", label: "Weak Magnet", icon: "🧲" },
] as const;

const PREVIEW_HEAT_TILES = [
  { sym: "NVDA", pct: "+2.4%", tone: "from-emerald-400/90 to-emerald-600/90", span: "col-span-2 row-span-2" },
  { sym: "RELIANCE", pct: "+1.1%", tone: "from-emerald-500/85 to-emerald-700/90", span: "col-span-2" },
  { sym: "AAPL", pct: "+0.8%", tone: "from-emerald-600/80 to-emerald-800/90", span: "" },
  { sym: "TCS", pct: "-0.5%", tone: "from-rose-600/85 to-rose-800/90", span: "" },
  { sym: "HDFC", pct: "+1.4%", tone: "from-emerald-500/85 to-emerald-700/90", span: "" },
  { sym: "TSLA", pct: "-2.1%", tone: "from-rose-500/90 to-rose-700/95", span: "" },
];

type MoneyNoteStyle = "usd100" | "inr500" | "inr200" | "eur100" | "coinGold" | "coinSilver";

type MoneyDrop = {
  id: number;
  styleType: MoneyNoteStyle;
  denom: string;
  currencySym: string;
  subLabel: string;
  leftPct: number;
  duration: number;
  delay: number;
  sway: number;
  tilt: number;
  spinX: number;
  spinY: number;
  scale: number;
  opacity: number;
};

const REAL_CASH_TYPES: Array<{
  styleType: MoneyNoteStyle;
  denom: string;
  currencySym: string;
  subLabel: string;
}> = [
  { styleType: "usd100", denom: "100", currencySym: "$", subLabel: "FEDERAL RESERVE" },
  { styleType: "inr500", denom: "500", currencySym: "₹", subLabel: "RESERVE BANK" },
  { styleType: "usd100", denom: "100", currencySym: "$", subLabel: "USA DOLLARS" },
  { styleType: "coinGold", denom: "1", currencySym: "$", subLabel: "GOLD" },
  { styleType: "inr200", denom: "200", currencySym: "₹", subLabel: "INDIA" },
  { styleType: "eur100", denom: "100", currencySym: "€", subLabel: "EURO" },
  { styleType: "inr500", denom: "500", currencySym: "₹", subLabel: "FIVE HUNDRED" },
  { styleType: "coinSilver", denom: "₹", currencySym: "₹", subLabel: "COIN" },
];

const MONEY_RAIN_DROPS: MoneyDrop[] = Array.from({ length: 64 }, (_, i) => {
  const token = REAL_CASH_TYPES[i % REAL_CASH_TYPES.length];
  return {
    id: i,
    styleType: token.styleType,
    denom: token.denom,
    currencySym: token.currencySym,
    subLabel: token.subLabel,
    leftPct: ((i * 23 + 4) % 95) + 1,
    duration: 6.8 + (i % 7) * 1.15,
    delay: -((i * 1.02) % 14),
    sway: (i % 2 === 0 ? 1 : -1) * (24 + (i % 5) * 8),
    tilt: ((i * 21) % 50) - 25,
    spinX: (i % 2 === 0 ? 1 : -1) * (28 + (i % 3) * 14),
    spinY: (i % 3 === 0 ? 1 : -1) * (34 + (i % 4) * 12),
    scale: 0.78 + (i % 4) * 0.14,
    opacity: 0.56 + (i % 4) * 0.1,
  };
});

function RealBanknote({ drop }: { drop: MoneyDrop }) {
  if (drop.styleType === "coinGold" || drop.styleType === "coinSilver") {
    const isGold = drop.styleType === "coinGold";
    return (
      <div
        className={`relative flex h-8 w-8 items-center justify-center rounded-full border-2 shadow-[0_6px_14px_rgba(0,0,0,0.55)] ${
          isGold
            ? "border-amber-200/80 bg-[radial-gradient(circle_at_30%_30%,#fef08a,#f59e0b_60%,#92400e)] text-amber-950"
            : "border-slate-100/80 bg-[radial-gradient(circle_at_30%_30%,#f8fafc,#94a3b8_62%,#334155)] text-slate-900"
        }`}
      >
        <span className="pointer-events-none absolute inset-[2px] rounded-full border border-dashed border-current opacity-35" />
        <span className="text-sm font-black drop-shadow-sm">
          {drop.currencySym}
        </span>
      </div>
    );
  }

  const palette =
    drop.styleType === "usd100"
      ? {
          paper:
            "bg-gradient-to-br from-[#d9ebd1] via-[#a7cba0] to-[#77a672] text-[#173b1f] border-[#265630]/80",
          ribbon: "bg-sky-700/35",
          seal: "border-[#1b4d27]/60 bg-[#92bd8a]/70",
        }
      : drop.styleType === "inr500"
        ? {
            paper:
              "bg-gradient-to-br from-[#e2e4db] via-[#b8beb0] to-[#8f9887] text-[#283024] border-[#424b3d]/80",
            ribbon: "bg-emerald-700/35",
            seal: "border-[#3c4738]/60 bg-[#a9b1a0]/70",
          }
        : drop.styleType === "inr200"
          ? {
              paper:
                "bg-gradient-to-br from-[#fbe3bd] via-[#ebb46e] to-[#cb873f] text-[#4d2608] border-[#783f10]/80",
              ribbon: "bg-amber-900/30",
              seal: "border-[#6b340a]/60 bg-[#dfa056]/70",
            }
          : {
              paper:
                "bg-gradient-to-br from-[#d3efe2] via-[#8fd1b5] to-[#52a787] text-[#104030] border-[#1b5e47]/80",
              ribbon: "bg-teal-900/30",
              seal: "border-[#14533e]/60 bg-[#72bea0]/70",
            };

  return (
    <div
      className={`relative h-[44px] w-[96px] overflow-hidden rounded-[4px] border shadow-[0_8px_18px_rgba(0,0,0,0.55)] ${palette.paper}`}
    >
      {/* Inner Engraved Currency Border */}
      <div className="pointer-events-none absolute inset-[3px] rounded-[2px] border border-current/45" />
      <div className="pointer-events-none absolute inset-[5px] rounded-[1px] border border-dotted border-current/30" />

      {/* Metallic Security Thread Strip */}
      <div
        className={`pointer-events-none absolute bottom-0 left-[63%] top-0 w-[3px] ${palette.ribbon}`}
      />

      {/* Fine Center Watermark Crest */}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div
          className={`flex h-7 w-7 items-center justify-center rounded-full border ${palette.seal}`}
        >
          <span className="text-[11px] font-black leading-none">
            {drop.currencySym}
          </span>
        </div>
      </div>

      {/* 4 Corner Denominations */}
      <span className="absolute left-1.5 top-1 font-mono text-[8px] font-black leading-none">
        {drop.currencySym}
        {drop.denom}
      </span>
      <span className="absolute right-1.5 top-1 font-mono text-[8px] font-black leading-none">
        {drop.denom}
      </span>
      <span className="absolute bottom-1 left-1.5 font-mono text-[7px] font-extrabold tracking-tight opacity-85 leading-none">
        MK{String(drop.id + 41).padStart(2, "0")}A
      </span>
      <span className="absolute bottom-1 right-1.5 font-mono text-[8px] font-black leading-none">
        {drop.currencySym}
        {drop.denom}
      </span>

      {/* Top Micro Bank Title */}
      <span className="absolute left-0 right-0 top-[4px] text-center font-mono text-[5px] font-bold tracking-[0.14em] opacity-75">
        {drop.subLabel}
      </span>
    </div>
  );
}

export default function TradingViewPreviewHome() {
  const reduceMotion = useReducedMotion();
  const [theme, setTheme] = useState<"oled" | "navy">("oled");
  const [moneyRain, setMoneyRain] = useState(true);
  const [liveRows, setLiveRows] = useState<LiveQuoteRow[]>(FALLBACK_TAPE);
  const [activeChartSymbol, setActiveChartSymbol] = useState("NASDAQ:NVDA");
  const [chartMode, setChartMode] = useState<"tradingview" | "converted">(
    "converted"
  );
  const [activeTool, setActiveTool] = useState<string>("crosshair");
  const [searchText, setSearchText] = useState("");
  const [previewCurrency, setPreviewCurrency] = useState("USD");

  useEffect(() => {
    let active = true;

    async function hydrateLiveFeeds() {
      try {
        const [usRes, indiaRes, cryptoRes] = await Promise.allSettled([
          fetch("/api/markets"),
          fetch("/api/india"),
          fetch("/api/crypto"),
        ]);

        if (!active) return;
        const assembled: LiveQuoteRow[] = [];

        if (usRes.status === "fulfilled" && usRes.value.ok) {
          const usJson = await usRes.value.json();
          const list = Array.isArray(usJson?.stocks) ? usJson.stocks : [];
          for (const s of list.slice(0, 5)) {
            const p = Number(s.price);
            const pct = Number(s.percent_change);
            if (!Number.isFinite(p)) continue;
            const sym = String(s.symbol || "");
            const ex = String(s.exchange || "").toUpperCase().includes("NYSE")
              ? "NYSE"
              : "NASDAQ";
            assembled.push({
              id: `us-${sym}`,
              symbol: sym,
              name: String(s.name || sym),
              chartSymbol: sym.includes(":") ? sym : `${ex}:${sym}`,
              priceText: `$${p.toFixed(2)}`,
              pct: Number.isFinite(pct) ? pct : 0,
              market: "US",
            });
          }
        }

        if (indiaRes.status === "fulfilled" && indiaRes.value.ok) {
          const inJson = await indiaRes.value.json();
          const list = Array.isArray(inJson?.stocks) ? inJson.stocks : [];
          for (const s of list.slice(0, 4)) {
            const p = Number(s.price);
            const pct = Number(s.percentChange);
            if (!Number.isFinite(p)) continue;
            assembled.push({
              id: `in-${s.symbol}`,
              symbol: String(s.symbol),
              name: String(s.name || s.symbol),
              chartSymbol: String(s.chartSymbol || `NSE:${s.symbol}`),
              priceText: `₹${p.toLocaleString("en-IN", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}`,
              pct: Number.isFinite(pct) ? pct : 0,
              market: "INDIA",
            });
          }
        }

        if (cryptoRes.status === "fulfilled" && cryptoRes.value.ok) {
          const crJson = await cryptoRes.value.json();
          const list = Array.isArray(crJson?.crypto) ? crJson.crypto : [];
          for (const c of list.slice(0, 3)) {
            const p = Number(c.price);
            const pct = Number(c.percent_change);
            if (!Number.isFinite(p)) continue;
            const sym = String(c.symbol || "");
            assembled.push({
              id: `cr-${sym}`,
              symbol: sym,
              name: String(c.name || sym),
              chartSymbol: `BINANCE:${sym}USDT`,
              priceText: `$${p.toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}`,
              pct: Number.isFinite(pct) ? pct : 0,
              market: "CRYPTO",
            });
          }
        }

        if (active && assembled.length > 0) {
          setLiveRows(assembled);
        }
      } catch {
        // Keep graceful fallback ticker tape
      }
    }

    void hydrateLiveFeeds();
    return () => {
      active = false;
    };
  }, []);

  const filteredWatchlist = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return liveRows;
    return liveRows.filter(
      (r) =>
        r.symbol.toLowerCase().includes(q) ||
        r.name.toLowerCase().includes(q) ||
        r.market.toLowerCase().includes(q)
    );
  }, [liveRows, searchText]);

  const activeRow = useMemo(
    () =>
      liveRows.find((r) => r.chartSymbol === activeChartSymbol) ?? liveRows[0],
    [liveRows, activeChartSymbol]
  );

  const marqueeItems = useMemo(() => [...liveRows, ...liveRows], [liveRows]);

  const rootBg =
    theme === "oled"
      ? "bg-[#000000] text-white"
      : "bg-[#07111f] text-white";

  return (
    <div
      data-theme={theme}
      className={`relative min-h-screen overflow-x-hidden transition-colors duration-300 ${rootBg}`}
    >
      {/* Ambient TradingView Aurora & Subtle Grid Backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden"
      >
        <motion.div
          animate={
            reduceMotion
              ? undefined
              : {
                  scale: [1, 1.08, 1],
                  opacity: [0.35, 0.52, 0.35],
                }
          }
          transition={{ duration: 10, repeat: Infinity, ease: "easeInOut" }}
          className="absolute -top-44 left-1/2 h-[540px] w-[960px] -translate-x-1/2 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(41,98,255,0.28),rgba(6,182,212,0.12)_45%,transparent_72%)] blur-3xl"
        />
        <div
          className="absolute inset-0 opacity-[0.14]"
          style={{
            backgroundImage:
              "linear-gradient(to right, rgba(148,163,184,0.16) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.16) 1px, transparent 1px)",
            backgroundSize: "64px 64px",
            maskImage:
              "radial-gradient(ellipse 80% 55% at 50% 15%, black 35%, transparent 100%)",
          }}
        />

        {/* Animated Realistic Falling Cash Background */}
        {moneyRain && !reduceMotion && (
          <div className="absolute inset-0 overflow-hidden">
            {MONEY_RAIN_DROPS.map((drop) => (
              <motion.div
                key={drop.id}
                initial={{
                  y: "-16vh",
                  x: 0,
                  rotate: drop.tilt,
                  rotateX: 0,
                  rotateY: 0,
                  opacity: 0,
                }}
                animate={{
                  y: "114vh",
                  x: [0, drop.sway, -drop.sway * 0.85, drop.sway * 0.4, 0],
                  rotate: [
                    drop.tilt,
                    drop.tilt + 28,
                    drop.tilt - 22,
                    drop.tilt + 16,
                  ],
                  rotateX: [0, drop.spinX, -drop.spinX * 0.7, 0],
                  rotateY: [0, drop.spinY, -drop.spinY, 0],
                  opacity: [0, drop.opacity, drop.opacity, 0],
                }}
                transition={{
                  duration: drop.duration,
                  delay: drop.delay,
                  repeat: Infinity,
                  ease: "linear",
                }}
                style={{
                  left: `${drop.leftPct}%`,
                  scale: drop.scale,
                  transformPerspective: 700,
                }}
                className="absolute top-0 select-none will-change-transform"
              >
                <RealBanknote drop={drop} />
              </motion.div>
            ))}
          </div>
        )}
      </div>

      {/* TradingView-Style Sticky Glass Header */}
      <header className="sticky top-0 z-50 border-b border-slate-800/80 bg-[var(--mtk-header)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-5 py-3">
          <div className="flex items-center gap-3">
            <Link href="/preview" className="inline-flex items-center">
              <MarktickrLogo size="sm" />
            </Link>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#2962FF]/50 bg-[#2962FF]/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-sky-300">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan-300" />
              TradingView UI Preview
            </span>
          </div>

          <nav className="hidden items-center gap-1 text-xs font-semibold text-slate-300 md:flex">
            {[
              { href: "#superchart-stage", label: "Supercharts" },
              { href: "#bento-showcase", label: "Heatmaps" },
              { href: "#bento-showcase", label: "AI Quant" },
              { href: "/#ipo", label: "India IPOs" },
              { href: "/#india-nse", label: "NSE Live" },
            ].map((item) => (
              <Link
                key={item.label}
                href={item.href}
                className="rounded-full px-3 py-1.5 transition hover:bg-slate-800/80 hover:text-white"
              >
                {item.label}
              </Link>
            ))}
          </nav>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMoneyRain((prev) => !prev)}
              className={`rounded-full border px-3 py-1 text-[11px] font-semibold transition ${
                moneyRain
                  ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-300"
                  : "border-slate-800 bg-[var(--mtk-inset)] text-slate-400 hover:text-white"
              }`}
            >
              💸 {moneyRain ? "Money Rain: On" : "Money Rain: Off"}
            </button>

            <div className="flex items-center rounded-full border border-slate-800 bg-[var(--mtk-inset)] p-0.5 text-[11px] font-semibold">
              {(["oled", "navy"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setTheme(mode)}
                  className={`rounded-full px-2.5 py-1 capitalize transition ${
                    theme === mode
                      ? "bg-white text-slate-950"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  {mode === "oled" ? "Black" : "Navy"}
                </button>
              ))}
            </div>

            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-[#2962FF] via-cyan-500 to-emerald-400 px-4 py-2 text-xs font-bold text-white shadow-[0_0_24px_rgba(41,98,255,0.45)] transition hover:scale-[1.03] hover:brightness-110"
            >
              <span>Launch Terminal</span>
              <span>→</span>
            </Link>
          </div>
        </div>

        {/* Smooth Infinite Live Ticker Tape */}
        <div className="group relative overflow-hidden border-t border-slate-800/70 bg-black/50 py-1.5">
          <motion.div
            animate={
              reduceMotion
                ? undefined
                : { x: ["0%", "-50%"] }
            }
            transition={{ duration: 32, repeat: Infinity, ease: "linear" }}
            className="flex w-max items-center gap-6 px-4 group-hover:[animation-play-state:paused]"
          >
            {marqueeItems.map((row, idx) => (
              <button
                key={`${row.id}-${idx}`}
                type="button"
                onClick={() => setActiveChartSymbol(row.chartSymbol)}
                className="flex items-center gap-2 rounded-full border border-slate-800/80 bg-[var(--mtk-panel)] px-3 py-1 text-xs transition hover:border-cyan-400/60"
              >
                <span className="text-[10px] font-bold text-slate-400">
                  {row.market}
                </span>
                <span className="font-bold text-white">{row.symbol}</span>
                <span className="tabular-nums text-slate-200">
                  {row.priceText}
                </span>
                <span
                  className={`font-bold tabular-nums ${
                    row.pct >= 0 ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  {row.pct >= 0 ? "+" : ""}
                  {row.pct.toFixed(2)}%
                </span>
              </button>
            ))}
          </motion.div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-7xl px-5 pb-20 pt-14 sm:pt-20">
        {/* Iconic TradingView-Inspired Hero */}
        <section className="mx-auto max-w-4xl text-center">
          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45 }}
            className="inline-flex items-center gap-2 rounded-full border border-[#2962FF]/45 bg-[#2962FF]/10 px-4 py-1.5 text-xs font-semibold text-sky-300"
          >
            <span className="h-2 w-2 animate-ping rounded-full bg-[#2962FF]" />
            <span>Preview Home · Live US + India NSE + Gemini 3.5 AI</span>
          </motion.div>

          <motion.h1
            initial={reduceMotion ? false : { opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, delay: 0.08 }}
            className="mt-6 text-5xl font-extrabold tracking-tight text-white sm:text-7xl"
          >
            Look first.
            <span className="mt-1 block bg-gradient-to-r from-[#4f8dff] via-cyan-300 to-emerald-300 bg-clip-text text-transparent">
              Then leap.
            </span>
          </motion.h1>

          <motion.p
            initial={reduceMotion ? false : { opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, delay: 0.16 }}
            className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-slate-300 sm:text-lg"
          >
            A TradingView-inspired homepage preview for MARKTICKR: real-time
            Supercharts, sector heatmaps, Angel One NSE 2,826+ stocks, Indian
            IPO tracker, and sub-second streaming Gemini AI Quant analysis.
          </motion.p>

          <motion.div
            initial={reduceMotion ? false : { opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, delay: 0.24 }}
            className="mt-8 flex flex-wrap items-center justify-center gap-3.5"
          >
            <Link
              href="/"
              className="inline-flex items-center gap-2 rounded-full bg-white px-7 py-3.5 text-sm font-bold text-slate-950 shadow-[0_0_32px_rgba(255,255,255,0.25)] transition hover:scale-[1.03] hover:bg-cyan-200"
            >
              <span>Open Live Website</span>
              <span>→</span>
            </Link>
            <a
              href="#superchart-stage"
              className="inline-flex items-center gap-2 rounded-full border border-slate-700 bg-[var(--mtk-panel)] px-6 py-3.5 text-sm font-semibold text-slate-200 transition hover:border-cyan-400/70 hover:text-white"
            >
              <span>Interact with Superchart</span>
              <span>↓</span>
            </a>
          </motion.div>
        </section>

        {/* Centerpiece Interactive TradingView Superchart Stage */}
        <motion.section
          id="superchart-stage"
          initial={reduceMotion ? false : { opacity: 0, y: 28, scale: 0.985 }}
          whileInView={{ opacity: 1, y: 0, scale: 1 }}
          viewport={{ once: true, amount: 0.15 }}
          transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
          className="mt-14 scroll-mt-28"
        >
          <RgbCard
            hoverable={false}
            interactiveSpotlight={false}
            variant="gemini"
            className="overflow-hidden bg-[#0a0e17] p-0"
          >
            {/* Mockup Window Top Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/90 bg-[#0d121d] px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="hidden items-center gap-1.5 sm:inline-flex">
                  <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80" />
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" />
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
                </span>
                <span className="ml-1 text-xs font-bold text-white">
                  {activeRow?.symbol ?? activeChartSymbol}
                </span>
                <span className="text-[11px] text-slate-400">
                  {activeRow?.name}
                </span>
                {activeRow && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${
                      activeRow.pct >= 0
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-rose-500/15 text-rose-300"
                    }`}
                  >
                    {activeRow.priceText} ({activeRow.pct >= 0 ? "+" : ""}
                    {activeRow.pct.toFixed(2)}%)
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center rounded-lg border border-slate-800 bg-[#06090f] p-0.5 text-[11px] font-semibold">
                  {(
                    [
                      { id: "converted", label: "MARKTICKR Candles + Indicators" },
                      { id: "tradingview", label: "TradingView Widget" },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setChartMode(m.id)}
                      className={`rounded-md px-2.5 py-1 transition ${
                        chartMode === m.id
                          ? "bg-[#2962FF] text-white"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                <Link
                  href="/#charts"
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1 text-[11px] font-semibold text-cyan-300 transition hover:border-cyan-400"
                >
                  Open in Terminal ↗
                </Link>
              </div>
            </div>

            {/* 3-Column TradingView Workbench: Left Tool Rail | Center Chart | Right Watchlist */}
            <div className="grid grid-cols-1 lg:grid-cols-[46px_1fr_270px]">
              {/* Left Drawing Tool Strip */}
              <div className="hidden flex-col items-center gap-2 border-r border-slate-800/80 bg-[#0b1019] py-3 lg:flex">
                {DRAWING_TOOLS.map((tool) => {
                  const active = activeTool === tool.id;
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      onClick={() => setActiveTool(tool.id)}
                      aria-label={tool.label}
                      className={`relative flex h-8 w-8 items-center justify-center rounded-lg text-sm font-bold transition ${
                        active
                          ? "text-white"
                          : "text-slate-400 hover:bg-slate-800/80 hover:text-slate-200"
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="tv-tool-pill"
                          transition={{
                            type: "spring",
                            stiffness: 420,
                            damping: 30,
                          }}
                          className="absolute inset-0 rounded-lg bg-[#2962FF]/25 ring-1 ring-[#2962FF]/60"
                        />
                      )}
                      <span className="relative z-10">{tool.icon}</span>
                    </button>
                  );
                })}
              </div>

              {/* Center Live Interactive Chart */}
              <div className="min-w-0 bg-[#06090f] p-3">
                <StockChart
                  key={`${activeChartSymbol}-${chartMode}`}
                  symbol={activeChartSymbol}
                  defaultMode={chartMode}
                  theme={theme}
                />
              </div>

              {/* Right Interactive Watchlist Rail */}
              <aside className="flex flex-col border-t border-slate-800/80 bg-[#0b1019] lg:border-l lg:border-t-0">
                <div className="border-b border-slate-800/80 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                      Live Watchlist
                    </span>
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                      {liveRows.length} Feeds
                    </span>
                  </div>
                  <input
                    type="text"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="Filter symbol..."
                    className="w-full rounded-lg border border-slate-800 bg-[#06090f] px-2.5 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-[#2962FF]"
                  />
                </div>

                <div className="max-h-[430px] flex-1 space-y-1 overflow-y-auto p-2">
                  {filteredWatchlist.map((row) => {
                    const isSelected = row.chartSymbol === activeChartSymbol;
                    return (
                      <button
                        key={row.id}
                        type="button"
                        onClick={() => setActiveChartSymbol(row.chartSymbol)}
                        className={`relative flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left transition ${
                          isSelected
                            ? "text-white"
                            : "text-slate-300 hover:bg-slate-800/60"
                        }`}
                      >
                        {isSelected && (
                          <motion.span
                            layoutId="tv-watchlist-active"
                            transition={{
                              type: "spring",
                              stiffness: 380,
                              damping: 30,
                            }}
                            className="absolute inset-0 rounded-lg border border-[#2962FF]/60 bg-[#2962FF]/15"
                          />
                        )}
                        <div className="relative z-10 min-w-0 pr-2">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-bold">
                              {row.symbol}
                            </span>
                            <span className="rounded bg-slate-800 px-1 py-0.5 text-[9px] text-slate-400">
                              {row.market}
                            </span>
                          </div>
                          <p className="truncate text-[10px] text-slate-400">
                            {row.name}
                          </p>
                        </div>
                        <div className="relative z-10 text-right tabular-nums">
                          <p className="text-xs font-semibold text-white">
                            {row.priceText}
                          </p>
                          <p
                            className={`text-[10px] font-bold ${
                              row.pct >= 0
                                ? "text-emerald-400"
                                : "text-rose-400"
                            }`}
                          >
                            {row.pct >= 0 ? "+" : ""}
                            {row.pct.toFixed(2)}%
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </aside>
            </div>
          </RgbCard>
        </motion.section>

        {/* Animated Bento Showcase */}
        <section id="bento-showcase" className="mt-20 scroll-mt-28">
          <div className="mb-8 text-center">
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-cyan-300">
              Platform Capabilities
            </p>
            <h2 className="mt-2 text-3xl font-extrabold text-white sm:text-4xl">
              Built like a TradingView desk. Powered by AI.
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            {/* Bento 1: Animated Heatmap Mosaic */}
            <motion.div
              initial={reduceMotion ? false : { opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.2 }}
              transition={{ duration: 0.45 }}
            >
              <RgbCard variant="forex" className="h-full bg-[var(--mtk-panel)] p-5">
                <div className="flex items-center justify-between">
                  <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold text-emerald-300">
                    US + NIFTY 50 HEATMAPS
                  </span>
                  <Link
                    href="/#heatmaps"
                    className="text-xs font-semibold text-cyan-300 hover:underline"
                  >
                    Open Live →
                  </Link>
                </div>
                <h3 className="mt-3 text-xl font-bold text-white">
                  Sector-Grouped Treemaps
                </h3>
                <p className="mt-1 text-xs text-slate-400">
                  Market-cap weighted blocks, advance/decline breadth bar,
                  sector zoom, and floating spring HUD tooltips.
                </p>

                <div className="mt-4 grid h-36 grid-cols-4 grid-rows-2 gap-1.5">
                  {PREVIEW_HEAT_TILES.map((tile, idx) => (
                    <motion.div
                      key={tile.sym}
                      animate={
                        reduceMotion
                          ? undefined
                          : { opacity: [0.88, 1, 0.88] }
                      }
                      transition={{
                        duration: 2.8,
                        delay: idx * 0.3,
                        repeat: Infinity,
                      }}
                      className={`flex flex-col items-center justify-center rounded-md bg-gradient-to-br p-1 text-center shadow-inner ${tile.tone} ${tile.span}`}
                    >
                      <span className="text-[11px] font-extrabold text-white">
                        {tile.sym}
                      </span>
                      <span className="text-[10px] font-bold text-white/90">
                        {tile.pct}
                      </span>
                    </motion.div>
                  ))}
                </div>
              </RgbCard>
            </motion.div>

            {/* Bento 2: Streaming Gemini AI Quant */}
            <motion.div
              initial={reduceMotion ? false : { opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.2 }}
              transition={{ duration: 0.45, delay: 0.08 }}
            >
              <RgbCard variant="gemini" className="h-full bg-[var(--mtk-panel)] p-5">
                <div className="flex items-center justify-between">
                  <span className="rounded-full bg-blue-500/15 px-2.5 py-0.5 text-[10px] font-bold text-sky-300">
                    STREAMING AI ANALYST
                  </span>
                  <Link
                    href="/#analyst"
                    className="text-xs font-semibold text-cyan-300 hover:underline"
                  >
                    Try AI →
                  </Link>
                </div>
                <h3 className="mt-3 text-xl font-bold text-white">
                  Quant, DCF &amp; 2,000 Monte Carlo Paths
                </h3>
                <p className="mt-1 text-xs text-slate-400">
                  Sub-second NDJSON quant cards paired with plain-English Gemini
                  3.5 Flash-Lite verdicts and Wall Street Giants consensus.
                </p>

                <div className="mt-4 rounded-xl border border-slate-800 bg-[var(--mtk-inset)] p-3">
                  <div className="flex items-center justify-between text-xs font-bold">
                    <span className="text-emerald-300">BULLISH VERDICT</span>
                    <span className="tabular-nums text-white">78 / 100</span>
                  </div>
                  <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <motion.div
                      initial={reduceMotion ? { width: "78%" } : { width: "12%" }}
                      whileInView={{ width: "78%" }}
                      viewport={{ once: true }}
                      transition={{ duration: 1.1, ease: "easeOut" }}
                      className="h-full rounded-full bg-gradient-to-r from-rose-500 via-amber-400 to-emerald-400"
                    />
                  </div>
                  <div className="mt-3 flex items-center justify-between text-[11px] text-slate-400">
                    <span>Quant UI: ~580ms</span>
                    <span>Risk Score: 742 / 850</span>
                  </div>
                </div>
              </RgbCard>
            </motion.div>

            {/* Bento 3: Indian IPO Tracker */}
            <motion.div
              initial={reduceMotion ? false : { opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.2 }}
              transition={{ duration: 0.45, delay: 0.14 }}
            >
              <RgbCard variant="india" className="h-full bg-[var(--mtk-panel)] p-5">
                <div className="flex items-center justify-between">
                  <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold text-amber-300">
                    INDIA MAINBOARD &amp; SME IPO
                  </span>
                  <Link
                    href="/#ipo"
                    className="text-xs font-semibold text-amber-300 hover:underline"
                  >
                    View IPOs →
                  </Link>
                </div>
                <h3 className="mt-3 text-xl font-bold text-white">
                  QIB, NII &amp; Retail Demand Tracker
                </h3>
                <p className="mt-1 text-xs text-slate-400">
                  Live issue subscription breakdown, 3-Year financials, RHP
                  Pros/Cons, and dedicated IPO-mode AI research.
                </p>

                <div className="mt-4 space-y-2 rounded-xl border border-slate-800 bg-[var(--mtk-inset)] p-3 text-[11px]">
                  {[
                    { label: "QIB Institutional", val: "64.2x", w: "86%" },
                    { label: "NII High Net Worth", val: "38.5x", w: "68%" },
                    { label: "Retail Individual", val: "24.8x", w: "52%" },
                  ].map((bar) => (
                    <div key={bar.label}>
                      <div className="flex justify-between font-semibold text-slate-300">
                        <span>{bar.label}</span>
                        <span className="text-amber-300">{bar.val}</span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-800">
                        <motion.div
                          initial={reduceMotion ? { width: bar.w } : { width: "0%" }}
                          whileInView={{ width: bar.w }}
                          viewport={{ once: true }}
                          transition={{ duration: 0.9, ease: "easeOut" }}
                          className="h-full rounded-full bg-gradient-to-r from-amber-400 to-emerald-400"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </RgbCard>
            </motion.div>

            {/* Bento 4: Multi-Currency Interactive Switcher */}
            <motion.div
              initial={reduceMotion ? false : { opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.2 }}
              transition={{ duration: 0.45, delay: 0.2 }}
            >
              <RgbCard variant="gold" className="h-full bg-[var(--mtk-panel)] p-5">
                <div className="flex items-center justify-between">
                  <span className="rounded-full bg-cyan-500/15 px-2.5 py-0.5 text-[10px] font-bold text-cyan-300">
                    GLOBAL CURRENCY CONVERSION
                  </span>
                  <Link
                    href="/#metals"
                    className="text-xs font-semibold text-cyan-300 hover:underline"
                  >
                    Open Desk →
                  </Link>
                </div>
                <h3 className="mt-3 text-xl font-bold text-white">
                  Instant Cross-Currency Terminal
                </h3>
                <p className="mt-1 text-xs text-slate-400">
                  Switch stocks, crypto, metals (1g–1kg / oz), and charts
                  simultaneously across USD, INR, EUR, GBP, JPY, and AED.
                </p>

                <div className="mt-4 flex flex-wrap gap-2">
                  {[
                    { code: "USD", sym: "$", sample: "$3,808.10" },
                    { code: "INR", sym: "₹", sample: "₹3,23,688" },
                    { code: "EUR", sym: "€", sample: "€3,503.45" },
                    { code: "GBP", sym: "£", sample: "£2,970.31" },
                    { code: "JPY", sym: "¥", sample: "¥5,78,831" },
                    { code: "AED", sym: "د.إ", sample: "AED 13,985" },
                  ].map((c) => {
                    const active = previewCurrency === c.code;
                    return (
                      <button
                        key={c.code}
                        type="button"
                        onClick={() => setPreviewCurrency(c.code)}
                        className={`relative rounded-xl border px-3 py-2 text-xs font-bold transition ${
                          active
                            ? "border-amber-300 text-slate-950"
                            : "border-slate-700 bg-[var(--mtk-inset)] text-slate-300 hover:border-amber-400/50"
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="preview-ccy-pill"
                            transition={{
                              type: "spring",
                              stiffness: 400,
                              damping: 30,
                            }}
                            className="absolute inset-0 rounded-[11px] bg-gradient-to-r from-amber-300 to-yellow-400"
                          />
                        )}
                        <span className="relative z-10">
                          {c.sym} {c.code}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <AnimatePresence mode="wait">
                  <motion.p
                    key={previewCurrency}
                    initial={reduceMotion ? false : { opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduceMotion ? undefined : { opacity: 0, y: -4 }}
                    transition={{ duration: 0.16 }}
                    className="mt-3 text-xs font-semibold text-amber-200 tabular-nums"
                  >
                    Gold Benchmark ({previewCurrency}):{" "}
                    {previewCurrency === "INR"
                      ? "₹3,23,688 / oz"
                      : previewCurrency === "EUR"
                        ? "€3,503.45 / oz"
                        : previewCurrency === "GBP"
                          ? "£2,970.31 / oz"
                          : previewCurrency === "JPY"
                            ? "¥5,78,831 / oz"
                            : previewCurrency === "AED"
                              ? "د.إ 13,985 / oz"
                              : "$3,808.10 / oz"}
                  </motion.p>
                </AnimatePresence>
              </RgbCard>
            </motion.div>
          </div>
        </section>

        {/* Bottom Stats & Terminal Launch Banner */}
        <section className="mt-16 rounded-3xl border border-slate-800/90 bg-[var(--mtk-panel)] p-8 text-center">
          <div className="grid grid-cols-2 gap-6 sm:grid-cols-4">
            {[
              { val: "2,826+", label: "NSE Equities Searchable" },
              { val: "2,000", label: "Student-t Monte Carlo Paths" },
              { val: "< 1s", label: "Streaming Quant Delivery" },
              { val: "6", label: "Global Display Currencies" },
            ].map((stat) => (
              <div key={stat.label}>
                <p className="text-2xl font-extrabold text-cyan-300 sm:text-3xl">
                  {stat.val}
                </p>
                <p className="mt-1 text-xs text-slate-400">{stat.label}</p>
              </div>
            ))}
          </div>

          <div className="mt-8 flex flex-col items-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-[#2962FF] via-cyan-500 to-emerald-400 px-8 py-3.5 text-sm font-bold text-white shadow-[0_0_28px_rgba(41,98,255,0.45)] transition hover:scale-[1.03]"
            >
              <span>Enter Main MARKTICKR Website</span>
              <span>→</span>
            </Link>
            <p className="text-[11px] text-slate-500">
              Preview route (<code className="text-slate-400">/preview</code>)
              — your original terminal at{" "}
              <code className="text-slate-400">/</code> is completely unchanged.
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}

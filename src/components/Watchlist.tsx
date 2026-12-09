
"use client";

import { useState, useSyncExternalStore } from "react";

type Stock = {
  symbol: string;
  name?: string;
};

type Crypto = {
  symbol: string;
};

type WatchlistAsset = {
  id: string;
  symbol: string;
  name: string;
  type: "Stock" | "Crypto";
  chartSymbol: string;
};

type WatchlistProps = {
  stocks: Stock[];
  crypto: Crypto[];
  onSelect: (symbol: string) => void;
};

const STORAGE_KEY = "marktickr-watchlist-tracker";
const CHANGE_EVENT = "marktickr-watchlist-tracker-change";
const EMPTY_ASSETS: WatchlistAsset[] = [];

let cachedRaw: string | null = null;
let cachedParsed: WatchlistAsset[] = EMPTY_ASSETS;

function isValidWatchlistAsset(item: unknown): item is WatchlistAsset {
  if (!item || typeof item !== "object") return false;
  const candidate = item as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.symbol === "string" &&
    typeof candidate.name === "string" &&
    (candidate.type === "Stock" || candidate.type === "Crypto") &&
    typeof candidate.chartSymbol === "string"
  );
}

function getWatchlistSnapshot(): WatchlistAsset[] {
  if (typeof window === "undefined") return EMPTY_ASSETS;

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) return cachedParsed;

    cachedRaw = raw;
    if (!raw) {
      cachedParsed = EMPTY_ASSETS;
      return cachedParsed;
    }

    const parsed: unknown = JSON.parse(raw);
    cachedParsed = Array.isArray(parsed)
      ? parsed.filter(isValidWatchlistAsset)
      : EMPTY_ASSETS;
    return cachedParsed;
  } catch {
    return EMPTY_ASSETS;
  }
}

function getServerSnapshot(): WatchlistAsset[] {
  return EMPTY_ASSETS;
}

function subscribeWatchlist(callback: () => void) {
  if (typeof window === "undefined") return () => {};

  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === STORAGE_KEY) {
      callback();
    }
  };

  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, callback);

  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, callback);
  };
}

function writeWatchlist(assets: WatchlistAsset[]) {
  try {
    const serialized = JSON.stringify(assets);
    cachedRaw = serialized;
    cachedParsed = assets;
    localStorage.setItem(STORAGE_KEY, serialized);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    console.error("Unable to save watchlist.");
  }
}

export default function Watchlist({
  stocks,
  crypto,
  onSelect,
}: WatchlistProps) {
  const savedAssets = useSyncExternalStore(
    subscribeWatchlist,
    getWatchlistSnapshot,
    getServerSnapshot
  );
  const [selectedAsset, setSelectedAsset] = useState("");

  const availableAssets: WatchlistAsset[] = [
    ...stocks.map((stock) => ({
      id: `stock-${stock.symbol}`,
      symbol: stock.symbol,
      name: stock.name || stock.symbol,
      type: "Stock" as const,
      chartSymbol: stock.symbol.includes(":")
        ? stock.symbol
        : `NASDAQ:${stock.symbol}`,
    })),
    ...crypto.map((coin) => ({
      id: `crypto-${coin.symbol}`,
      symbol: coin.symbol,
      name: coin.symbol,
      type: "Crypto" as const,
      chartSymbol: `BINANCE:${coin.symbol}USDT`,
    })),
  ];

  function addAsset() {
    const asset = availableAssets.find(
      (item) => item.id === selectedAsset
    );

    if (!asset) return;

    if (!savedAssets.some((item) => item.id === asset.id)) {
      writeWatchlist([...savedAssets, asset]);
    }

    setSelectedAsset("");
  }

  function removeAsset(id: string) {
    writeWatchlist(savedAssets.filter((asset) => asset.id !== id));
  }

  return (
    <section className="rounded-2xl border border-slate-800/90 bg-[var(--mtk-card)] p-6">
      <div className="mb-5">
        <p className="mb-2 text-sm font-semibold tracking-widest text-cyan-400">
          YOUR PERSONAL MARKET TRACKER
        </p>

        <h2 className="text-2xl font-bold">My Watchlist</h2>

        <p className="mt-2 text-sm text-slate-400">
          Keep your favourite stocks and cryptocurrencies in one place.
        </p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row">
        <select
          value={selectedAsset}
          onChange={(event) => setSelectedAsset(event.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-slate-800 bg-[var(--mtk-inset)] px-4 py-3 text-white outline-none focus:border-cyan-400"
        >
          <option value="">Choose a stock or cryptocurrency</option>

          {availableAssets.map((asset) => (
            <option key={asset.id} value={asset.id}>
              {asset.name} ({asset.symbol}) — {asset.type}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={addAsset}
          disabled={!selectedAsset}
          className="rounded-lg bg-cyan-400 px-6 py-3 font-semibold text-slate-950 transition hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-40"
        >
          + Add to Watchlist
        </button>
      </div>

      <div className="mt-6 space-y-3">
        {savedAssets.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-700 p-8 text-center">
            <p className="text-slate-300">
              Your watchlist is empty.
            </p>
            <p className="mt-2 text-sm text-slate-500">
              Select an asset above to start tracking it.
            </p>
          </div>
        ) : (
          savedAssets.map((asset) => (
            <div
              key={asset.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[var(--mtk-inset)] p-4"
            >
              <div>
                <p className="font-semibold">{asset.name}</p>
                <p className="mt-1 text-xs text-slate-400">
                  {asset.symbol} · {asset.type}
                </p>
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => onSelect(asset.chartSymbol)}
                  className="rounded-lg border border-cyan-500 px-3 py-2 text-sm font-semibold text-cyan-400 transition hover:bg-cyan-400 hover:text-slate-950"
                >
                  View Chart
                </button>

                <button
                  type="button"
                  onClick={() => removeAsset(asset.id)}
                  className="rounded-lg border border-red-500/40 px-3 py-2 text-sm text-red-400 transition hover:bg-red-500/10"
                >
                  Remove
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      <p className="mt-5 text-xs text-slate-500">
        Your saved watchlist stays in this browser on this device.
      </p>
    </section>
  );
}

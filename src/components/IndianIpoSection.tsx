"use client";

import type { IndianIpoItem, IndianIpoStatus } from "@/app/api/ipo/route";
import GeminiSparkle from "@/components/GeminiSparkle";
import RgbCard from "@/components/RgbCard";
import Image from "next/image";
import { useMemo, useState } from "react";

type IndianIpoSectionProps = {
  ipos: IndianIpoItem[];
  counts: Record<IndianIpoStatus, number>;
  loading: boolean;
  error: string;
  updatedAt?: string;
  source?: string;
  onRefresh: () => void;
  displayCurrency: string;
  displayRate: number;
  displaySymbol: string;
  inrPerUsd: number;
  onAskAi: (prompt: string) => void;
};

const STATUS_TABS: Array<{
  id: IndianIpoStatus;
  label: string;
  accent: string;
}> = [
  { id: "open", label: "Open Now", accent: "text-emerald-300" },
  { id: "pre_apply", label: "Pre-Apply", accent: "text-cyan-300" },
  { id: "upcoming", label: "Upcoming", accent: "text-amber-300" },
  { id: "closed", label: "Closed / Allotment", accent: "text-slate-300" },
  { id: "listed", label: "Recently Listed", accent: "text-purple-300" },
];

function formatInr(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `₹${value.toLocaleString("en-IN", {
    maximumFractionDigits: value % 1 === 0 ? 0 : 2,
  })}`;
}

function formatConvertedInr(
  inrValue: number,
  displayCurrency: string,
  displayRate: number,
  displaySymbol: string,
  inrPerUsd: number
): string {
  const rate =
    displayCurrency === "INR" ? 1 : displayRate / Math.max(1, inrPerUsd);
  const converted = inrValue * rate;
  const prefix = displaySymbol.length > 2 ? `${displaySymbol} ` : displaySymbol;
  const decimals =
    displayCurrency === "JPY" && Math.abs(converted) >= 100 ? 0 : 2;
  return `${prefix}${converted.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

function formatShortDate(iso: string | null): string {
  if (!iso) return "TBA";
  const parsed = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    timeZone: "UTC",
  });
}

function IpoLogo({ name, logoUrl }: { name: string; logoUrl: string | null }) {
  const [failed, setFailed] = useState(false);

  if (!logoUrl || failed) {
    const initials = name
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0] || "")
      .join("")
      .toUpperCase();
    return (
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-xs font-bold text-amber-300">
        {initials || "IPO"}
      </div>
    );
  }

  return (
    <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-700/70 bg-white/95 p-1">
      <Image
        src={logoUrl}
        alt={`${name} logo`}
        width={36}
        height={36}
        unoptimized
        className="h-full w-full object-contain"
        onError={() => setFailed(true)}
      />
    </div>
  );
}

export default function IndianIpoSection({
  ipos,
  counts,
  loading,
  error,
  updatedAt,
  source,
  onRefresh,
  displayCurrency,
  displayRate,
  displaySymbol,
  inrPerUsd,
  onAskAi,
}: IndianIpoSectionProps) {
  const [activeTab, setActiveTab] = useState<IndianIpoStatus>("open");
  const [boardFilter, setBoardFilter] = useState<"all" | "mainboard" | "sme">(
    "all"
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [showAllTab, setShowAllTab] = useState(false);

  const filteredIpos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return ipos.filter((item) => {
      if (item.status !== activeTab) return false;
      if (boardFilter === "mainboard" && item.isSme) return false;
      if (boardFilter === "sme" && !item.isSme) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.symbol.toLowerCase().includes(q) ||
        item.additionalText.toLowerCase().includes(q)
      );
    });
  }, [ipos, activeTab, boardFilter, searchQuery]);

  const displayedIpos =
    showAllTab || searchQuery.trim()
      ? filteredIpos
      : filteredIpos.slice(0, 8);

  return (
    <section id="ipo" className="mb-14 scroll-mt-24">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="mb-1.5 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-0.5 text-[11px] font-bold uppercase tracking-wider text-emerald-300">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              India Primary Market · NSE &amp; BSE
            </span>
            {counts.open > 0 && (
              <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300">
                {counts.open} Open Now
              </span>
            )}
          </div>

          <h2 className="text-2xl font-bold text-white sm:text-3xl">
            Indian IPO Tracker
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Live Mainboard &amp; SME IPO subscription rates, price bands, lot
            investments, allotment schedules, and listing day gains.
            {source ? ` (${source})` : ""}
            {updatedAt
              ? ` · Updated ${new Date(updatedAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}`
              : ""}
          </p>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="rounded-lg border border-amber-500/60 bg-[var(--mtk-card)] px-4 py-2 text-xs font-semibold text-amber-300 transition hover:bg-amber-400 hover:text-slate-950 disabled:opacity-60"
        >
          {loading ? "Refreshing..." : "Refresh IPOs"}
        </button>
      </div>

      {/* Controls Bar: Status Tabs + Board Filter + Search */}
      <div className="mb-5 space-y-3 rounded-xl border border-slate-800 bg-[var(--mtk-well)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
            {STATUS_TABS.map((tab) => {
              const count = counts[tab.id] ?? 0;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab.id);
                    setShowAllTab(false);
                  }}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    isActive
                      ? "bg-gradient-to-r from-amber-400 to-emerald-400 text-slate-950 shadow-sm"
                      : "border border-slate-700 bg-[var(--mtk-control)] text-slate-300 hover:border-amber-400/50"
                  }`}
                >
                  {tab.label}{" "}
                  <span className="ml-1 opacity-75">({count})</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[var(--mtk-inset)] p-1">
            {(
              [
                { id: "all", label: "All Boards" },
                { id: "mainboard", label: "Mainboard" },
                { id: "sme", label: "SME" },
              ] as const
            ).map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => setBoardFilter(b.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                  boardFilter === b.id
                    ? "bg-amber-400 text-slate-950"
                    : "text-slate-300 hover:text-white"
                }`}
              >
                {b.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label htmlFor="indian-ipo-search" className="sr-only">
            Search Indian IPOs
          </label>
          <input
            id="indian-ipo-search"
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search IPOs by company name or symbol (e.g. Atomberg, Fibe, Encube)..."
            className="w-full rounded-lg border border-slate-700 bg-[var(--mtk-inset)] px-3.5 py-2 text-sm text-white placeholder-slate-400 outline-none focus:border-amber-400"
          />
        </div>
      </div>

      {/* Loading Skeleton */}
      {loading && ipos.length === 0 && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="h-52 animate-pulse rounded-xl border border-slate-800 bg-[var(--mtk-card)] p-5"
            />
          ))}
        </div>
      )}

      {/* Error */}
      {error && ipos.length === 0 && (
        <p className="text-sm text-rose-400">{error}</p>
      )}

      {/* Empty State */}
      {!loading && !error && displayedIpos.length === 0 && (
        <div className="rounded-xl border border-slate-800 bg-[var(--mtk-panel)] p-6 text-center text-sm text-slate-400">
          No Indian IPOs matched your current tab and filter.
        </div>
      )}

      {/* IPO Cards Grid */}
      {displayedIpos.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {displayedIpos.map((ipo) => {
            const hasGains =
              ipo.listingGainsPct !== null && Number.isFinite(ipo.listingGainsPct);
            const gainsPositive = (ipo.listingGainsPct ?? 0) >= 0;
            const subRate = ipo.totalSubscriptionRate;

            const priceBandText =
              ipo.minPrice !== null && ipo.maxPrice !== null
                ? ipo.minPrice === ipo.maxPrice
                  ? formatInr(ipo.maxPrice)
                  : `${formatInr(ipo.minPrice)} – ${formatInr(ipo.maxPrice)}`
                : ipo.issuePrice !== null
                  ? formatInr(ipo.issuePrice)
                  : "TBA";

            const refPrice = ipo.maxPrice ?? ipo.minPrice ?? ipo.issuePrice;

            return (
              <RgbCard
                key={ipo.id}
                variant="india"
                className="flex h-full flex-col justify-between bg-[var(--mtk-card)] p-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <IpoLogo name={ipo.name} logoUrl={ipo.logoUrl} />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${
                              ipo.isSme
                                ? "bg-purple-500/20 text-purple-300"
                                : "bg-amber-500/20 text-amber-300"
                            }`}
                          >
                            {ipo.isSme ? "SME" : "Mainboard"}
                          </span>
                          <span className="truncate text-[10px] font-semibold text-slate-400">
                            {ipo.symbol}
                          </span>
                        </div>
                        <h3 className="mt-1 truncate text-sm font-bold text-white">
                          {ipo.name}
                        </h3>
                      </div>
                    </div>

                    {subRate !== null && subRate > 0 ? (
                      <span className="shrink-0 rounded-md bg-emerald-500/15 px-2 py-0.5 text-xs font-bold text-emerald-300">
                        {subRate.toFixed(2)}x
                      </span>
                    ) : hasGains ? (
                      <span
                        className={`shrink-0 rounded-md px-2 py-0.5 text-xs font-bold ${
                          gainsPositive
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-rose-500/15 text-rose-300"
                        }`}
                      >
                        {gainsPositive ? "+" : ""}
                        {ipo.listingGainsPct!.toFixed(2)}%
                      </span>
                    ) : null}
                  </div>

                  {ipo.additionalText && (
                    <p className="mt-2.5 rounded-md border border-slate-800/90 bg-[var(--mtk-inset)] px-2.5 py-1.5 text-[11px] font-medium text-slate-300">
                      {ipo.additionalText}
                    </p>
                  )}

                  {/* Core Pricing & Lot Metrics */}
                  <div className="mt-3 grid grid-cols-2 gap-2 rounded-lg border border-slate-800 bg-[var(--mtk-inset)] p-2.5 text-xs">
                    <div>
                      <span className="block text-[10px] text-slate-400">
                        {ipo.status === "listed" ? "Issue Price" : "Price Band"}
                      </span>
                      <span className="mt-0.5 block font-bold tabular-nums text-white">
                        {priceBandText}
                      </span>
                      {displayCurrency !== "INR" && refPrice !== null && (
                        <span className="block text-[10px] text-slate-500">
                          ≈{" "}
                          {formatConvertedInr(
                            refPrice,
                            displayCurrency,
                            displayRate,
                            displaySymbol,
                            inrPerUsd
                          )}
                        </span>
                      )}
                    </div>

                    <div>
                      {ipo.status === "listed" && ipo.listingPrice !== null ? (
                        <>
                          <span className="block text-[10px] text-slate-400">
                            Listed At
                          </span>
                          <span
                            className={`mt-0.5 block font-bold tabular-nums ${
                              gainsPositive
                                ? "text-emerald-300"
                                : "text-rose-300"
                            }`}
                          >
                            {formatInr(ipo.listingPrice)}
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="block text-[10px] text-slate-400">
                            Lot / Min Invest
                          </span>
                          <span className="mt-0.5 block font-bold tabular-nums text-white">
                            {ipo.lotSize !== null
                              ? `${ipo.lotSize} sh · ${formatInr(ipo.minInvestmentInr)}`
                              : "TBA"}
                          </span>
                        </>
                      )}
                    </div>

                    <div>
                      <span className="block text-[10px] text-slate-400">
                        {ipo.biddingEndDate ? "Bidding Window" : "Open Date"}
                      </span>
                      <span className="mt-0.5 block font-semibold text-slate-200">
                        {ipo.biddingStartDate
                          ? `${formatShortDate(ipo.biddingStartDate)}${
                              ipo.biddingEndDate
                                ? ` – ${formatShortDate(ipo.biddingEndDate)}`
                                : ""
                            }`
                          : "TBA"}
                      </span>
                    </div>

                    <div>
                      <span className="block text-[10px] text-slate-400">
                        {ipo.allotmentDate
                          ? "Allotment"
                          : ipo.listingDate
                            ? "Listing Date"
                            : "Listing"}
                      </span>
                      <span className="mt-0.5 block font-semibold text-slate-200">
                        {formatShortDate(ipo.allotmentDate || ipo.listingDate)}
                      </span>
                    </div>

                    {ipo.issueSizeCr !== null && (
                      <div className="col-span-2 flex items-center justify-between border-t border-slate-800/80 pt-1.5 text-[11px]">
                        <span className="text-slate-400">Issue Size</span>
                        <span className="font-semibold text-slate-200">
                          ₹{ipo.issueSizeCr.toLocaleString("en-IN")} Cr
                          {ipo.sector ? ` · ${ipo.sector}` : ""}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Category-wise Subscription Breakdown (QIB / NII / Retail) */}
                  {ipo.subscriptionBreakdown.length > 0 && (
                    <div className="mt-2.5 grid grid-cols-3 gap-1.5 rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-2 text-center">
                      {ipo.subscriptionBreakdown.map((row) => (
                        <div key={row.category}>
                          <span className="block text-[9px] font-semibold uppercase tracking-wider text-slate-400">
                            {row.label}
                          </span>
                          <span className="mt-0.5 block text-xs font-bold tabular-nums text-emerald-300">
                            {row.rate.toFixed(2)}x
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Card Actions: Ask AI + RHP PDF */}
                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const subBreakdownText =
                        ipo.subscriptionBreakdown.length > 0
                          ? ` (${ipo.subscriptionBreakdown
                              .map((r) => `${r.label} ${r.rate.toFixed(2)}x`)
                              .join(", ")})`
                          : "";
                      const issueSizeText =
                        ipo.issueSizeCr !== null
                          ? `, issue size ₹${ipo.issueSizeCr} Cr`
                          : "";
                      const sectorText = ipo.sector
                        ? `, sector ${ipo.sector}`
                        : "";
                      onAskAi(
                        `Analyze Indian ${ipo.isSme ? "SME" : "Mainboard"} IPO ${ipo.name} (${ipo.symbol}), status ${ipo.status}, price band ${priceBandText}, lot size ${ipo.lotSize ?? "TBA"}${issueSizeText}${sectorText}, total subscription ${
                          subRate !== null ? `${subRate.toFixed(2)}x` : "N/A"
                        }${subBreakdownText}. Evaluate demand strength, valuation, listing gain outlook, and RHP risks in plain language.`
                      );
                    }}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-blue-500/40 bg-[var(--mtk-control)] px-2.5 py-1.5 text-[11px] font-semibold text-sky-200 transition hover:border-blue-400"
                  >
                    <GeminiSparkle className="h-3 w-3" />
                    <span>Ask AI</span>
                  </button>

                  {ipo.documentUrl && (
                    <a
                      href={ipo.documentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-lg border border-slate-700 bg-[var(--mtk-control)] px-2.5 py-1.5 text-[11px] font-semibold text-slate-300 transition hover:border-amber-400 hover:text-amber-300"
                    >
                      RHP ↗
                    </a>
                  )}
                </div>
              </RgbCard>
            );
          })}
        </div>
      )}

      {filteredIpos.length > 8 && !searchQuery.trim() && (
        <div className="mt-5 text-center">
          <button
            type="button"
            onClick={() => setShowAllTab(!showAllTab)}
            className="rounded-lg border border-amber-500/60 px-6 py-2.5 text-sm font-semibold text-amber-300 transition hover:bg-amber-400 hover:text-slate-950"
          >
            {showAllTab
              ? "Show Fewer IPOs ↑"
              : `View All ${filteredIpos.length} IPOs ↓`}
          </button>
        </div>
      )}
    </section>
  );
}

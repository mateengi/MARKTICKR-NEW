import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_DURATION = 5 * 60 * 1000; // 5m live IPO calendar cache

export type IndianIpoStatus =
  | "open"
  | "pre_apply"
  | "upcoming"
  | "closed"
  | "listed";

export type IndianIpoItem = {
  id: string;
  symbol: string;
  name: string;
  status: IndianIpoStatus;
  isSme: boolean;
  logoUrl: string | null;
  additionalText: string;
  minPrice: number | null;
  maxPrice: number | null;
  lotSize: number | null;
  minInvestmentInr: number | null;
  totalSubscriptionRate: number | null;
  biddingStartDate: string | null;
  biddingEndDate: string | null;
  allotmentDate: string | null;
  listingDate: string | null;
  issuePrice: number | null;
  listingPrice: number | null;
  listingGainsPct: number | null;
  documentUrl: string | null;
};

export type IndianIpoPayload = {
  ipos: IndianIpoItem[];
  counts: Record<IndianIpoStatus, number>;
  updatedAt: string;
  source: string;
};

let cachedPayload: { data: IndianIpoPayload; expiresAt: number } | null = null;
let pendingFetch: Promise<IndianIpoPayload> | null = null;

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function toSafeUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

function mapRawIpo(
  raw: unknown,
  status: IndianIpoStatus
): IndianIpoItem | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;

  const symbol =
    typeof item.symbol === "string" && item.symbol.trim()
      ? item.symbol.trim().toUpperCase()
      : "";
  const name =
    typeof item.growwShortName === "string" && item.growwShortName.trim()
      ? item.growwShortName.trim()
      : typeof item.companyName === "string" && item.companyName.trim()
        ? item.companyName.trim()
        : symbol;

  if (!name) return null;

  const searchId =
    typeof item.searchId === "string" && item.searchId.trim()
      ? item.searchId.trim()
      : `${status}-${symbol || name}`;

  const minPrice = toNum(item.minPrice);
  const maxPrice = toNum(item.maxPrice);
  const lotSize = toNum(item.lotSize) ?? toNum(item.minBidQuantity);
  const refPrice = maxPrice ?? minPrice;
  const minInvestmentInr =
    lotSize !== null && refPrice !== null ? Math.round(lotSize * refPrice) : null;

  return {
    id: `${status}:${searchId}`,
    symbol: symbol || name.slice(0, 12).toUpperCase(),
    name,
    status,
    isSme: Boolean(item.isSme),
    logoUrl: toSafeUrl(item.logoUrl),
    additionalText:
      typeof item.additionalTxt === "string" ? item.additionalTxt.trim() : "",
    minPrice,
    maxPrice,
    lotSize,
    minInvestmentInr,
    totalSubscriptionRate: toNum(item.totalSubscriptionRate),
    biddingStartDate:
      typeof item.biddingStartDate === "string" ? item.biddingStartDate : null,
    biddingEndDate:
      typeof item.biddingEndDate === "string" ? item.biddingEndDate : null,
    allotmentDate:
      typeof item.allotmentDate === "string" ? item.allotmentDate : null,
    listingDate:
      typeof item.listingDate === "string" ? item.listingDate : null,
    issuePrice: toNum(item.issuePrice),
    listingPrice: toNum(item.listingPrice),
    listingGainsPct: toNum(item.listingGains),
    documentUrl: toSafeUrl(item.documentUrl),
  };
}

async function fetchIndianIpos(): Promise<IndianIpoPayload> {
  const response = await fetch(
    "https://groww.in/v1/api/stocks_primary_market_data/v2/ipo/all",
    {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MARKTICKR/1.0)",
        Accept: "application/json",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
    }
  );

  if (!response.ok) {
    throw new Error(`IPO data provider HTTP ${response.status}`);
  }

  const json = await response.json();
  const orderMap = json?.ipoCompanyListingOrderMap || {};

  const buckets: Array<{ key: string; status: IndianIpoStatus }> = [
    { key: "ACTIVE", status: "open" },
    { key: "PRE_APPLY", status: "pre_apply" },
    { key: "UPCOMING", status: "upcoming" },
    { key: "CLOSED", status: "closed" },
    { key: "LISTED", status: "listed" },
  ];

  const ipos: IndianIpoItem[] = [];
  const counts: Record<IndianIpoStatus, number> = {
    open: 0,
    pre_apply: 0,
    upcoming: 0,
    closed: 0,
    listed: 0,
  };

  for (const bucket of buckets) {
    const rows: unknown[] = Array.isArray(orderMap[bucket.key])
      ? orderMap[bucket.key]
      : [];
    for (const row of rows) {
      const mapped = mapRawIpo(row, bucket.status);
      if (mapped) {
        ipos.push(mapped);
        counts[bucket.status]++;
      }
    }
  }

  return {
    ipos,
    counts,
    updatedAt: new Date().toISOString(),
    source: "Groww Primary Market Feed (NSE / BSE IPOs)",
  };
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const forceRefresh = searchParams.get("refresh") === "1";

    if (!forceRefresh && cachedPayload && Date.now() < cachedPayload.expiresAt) {
      return NextResponse.json(cachedPayload.data);
    }

    if (!pendingFetch) {
      pendingFetch = fetchIndianIpos().finally(() => {
        pendingFetch = null;
      });
    }

    const payload = await pendingFetch;
    if (payload.ipos.length > 0) {
      cachedPayload = {
        data: payload,
        expiresAt: Date.now() + CACHE_DURATION,
      };
    }

    return NextResponse.json(payload);
  } catch (error) {
    if (cachedPayload) {
      return NextResponse.json(cachedPayload.data);
    }
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Unable to load Indian IPO data.",
      },
      { status: 502 }
    );
  }
}

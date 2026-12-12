import { SECURITY_RATE_LIMIT_POLICIES } from "@/lib/security/rateLimit";
import {
  applyRateLimitHeaders,
  buildSanitizedErrorResponse,
  checkAdminAuth,
  guardEndpointRateLimit,
} from "@/lib/security/routeGuard";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_DURATION = 5 * 60 * 1000; // 5m live IPO calendar cache
const DETAIL_CACHE_DURATION = 10 * 60 * 1000; // 10m cached full IPO details

export type IndianIpoStatus =
  | "open"
  | "pre_apply"
  | "upcoming"
  | "closed"
  | "listed";

export type IpoSubscriptionRow = {
  category: string;
  label: string;
  rate: number;
};

export type IpoFinancialMetric = {
  title: string;
  yearly: Array<{ year: string; value: number }>;
};

export type IndianIpoDetail = {
  searchId: string;
  issueSizeCr: number | null;
  sector: string | null;
  registrar: string | null;
  rtaLink: string | null;
  isAllotmentAnnounced: boolean;
  faceValue: number | null;
  issueType: string | null;
  yearFounded: string | null;
  managingDirector: string | null;
  aboutCompany: string | null;
  documentUrl: string | null;
  totalSubscriptionRate: number | null;
  subscriptionBreakdown: IpoSubscriptionRow[];
  financials: IpoFinancialMetric[];
  pros: string[];
  cons: string[];
};

export type IndianIpoItem = {
  id: string;
  searchId: string;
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
  issueSizeCr: number | null;
  sector: string | null;
  registrar: string | null;
  totalSubscriptionRate: number | null;
  subscriptionBreakdown: IpoSubscriptionRow[];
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
const detailCache = new Map<
  string,
  { data: IndianIpoDetail; expiresAt: number }
>();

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
    searchId,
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
    issueSizeCr: null,
    sector: null,
    registrar: null,
    totalSubscriptionRate: toNum(item.totalSubscriptionRate),
    subscriptionBreakdown: [],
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

async function fetchIpoDetail(
  searchId: string,
  forceRefresh = false
): Promise<IndianIpoDetail | null> {
  if (!/^[a-z0-9-]+$/i.test(searchId)) return null;

  const existing = detailCache.get(searchId);
  if (!forceRefresh && existing && Date.now() < existing.expiresAt) {
    return existing.data;
  }

  try {
    const res = await fetch(`https://groww.in/ipo/${encodeURIComponent(searchId)}`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MARKTICKR/1.0)",
        Accept: "text/html",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(5500),
    });
    if (!res.ok) return null;

    const html = await res.text();
    const match = html.match(
      /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/
    );
    if (!match?.[1]) return null;

    const parsed = JSON.parse(match[1]);
    const ipoData = parsed?.props?.pageProps?.ipoData;
    if (!ipoData || typeof ipoData !== "object") return null;

    const rawIssueSize = toNum(ipoData.issueSize);
    const issueSizeCr =
      rawIssueSize !== null && rawIssueSize > 0
        ? Number((rawIssueSize / 1e7).toFixed(2))
        : null;

    const rawRates: unknown[] = Array.isArray(ipoData.subscriptionRates)
      ? ipoData.subscriptionRates
      : [];
    const breakdown: IpoSubscriptionRow[] = [];
    let totalRate: number | null = null;

    for (const r of rawRates) {
      if (!r || typeof r !== "object") continue;
      const row = r as Record<string, unknown>;
      const cat =
        typeof row.category === "string" ? row.category.toUpperCase() : "";
      const rate = toNum(row.subscriptionRate);
      if (!cat || rate === null) continue;

      if (cat === "TOTAL") {
        totalRate = rate;
        continue;
      }

      if (cat === "QIB" || cat === "NII" || cat === "RETAIL") {
        const label =
          cat === "QIB" ? "QIB" : cat === "NII" ? "NII" : "Retail";
        breakdown.push({ category: cat, label, rate });
      }
    }

    const rawFinancials: unknown[] = Array.isArray(ipoData.financials)
      ? ipoData.financials
      : [];
    const financials: IpoFinancialMetric[] = [];
    for (const rawFin of rawFinancials) {
      if (!rawFin || typeof rawFin !== "object") continue;
      const f = rawFin as Record<string, unknown>;
      const title = typeof f.title === "string" ? f.title.trim() : "";
      const yearlyObj =
        f.yearly && typeof f.yearly === "object"
          ? (f.yearly as Record<string, unknown>)
          : null;
      if (!title || !yearlyObj) continue;

      const yearly = Object.entries(yearlyObj)
        .map(([yr, val]) => {
          const num = toNum(val);
          return num !== null ? { year: yr, value: num } : null;
        })
        .filter((x): x is { year: string; value: number } => x !== null)
        .sort((a, b) => a.year.localeCompare(b.year));

      if (yearly.length > 0) {
        financials.push({ title, yearly });
      }
    }

    const aboutObj =
      ipoData.aboutCompany && typeof ipoData.aboutCompany === "object"
        ? (ipoData.aboutCompany as Record<string, unknown>)
        : null;

    const pros = Array.isArray(ipoData.pros)
      ? ipoData.pros
          .filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0)
          .slice(0, 6)
      : [];
    const cons = Array.isArray(ipoData.cons)
      ? ipoData.cons
          .filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0)
          .slice(0, 6)
      : [];

    const detail: IndianIpoDetail = {
      searchId,
      issueSizeCr,
      sector:
        typeof ipoData.sector === "string" && ipoData.sector.trim()
          ? ipoData.sector.trim()
          : null,
      registrar:
        typeof ipoData.registrar === "string" && ipoData.registrar.trim()
          ? ipoData.registrar.trim()
          : null,
      rtaLink: toSafeUrl(ipoData.rtaLink),
      isAllotmentAnnounced: Boolean(ipoData.isAllotmentAnnounced),
      faceValue: toNum(ipoData.faceValue),
      issueType:
        typeof ipoData.issueType === "string" ? ipoData.issueType.trim() : null,
      yearFounded:
        aboutObj && typeof aboutObj.yearFounded === "string"
          ? aboutObj.yearFounded.trim()
          : null,
      managingDirector:
        aboutObj && typeof aboutObj.managingDirector === "string"
          ? aboutObj.managingDirector.trim()
          : null,
      aboutCompany:
        aboutObj && typeof aboutObj.aboutCompany === "string"
          ? aboutObj.aboutCompany.trim()
          : null,
      documentUrl: toSafeUrl(ipoData.documentUrl),
      totalSubscriptionRate: totalRate,
      subscriptionBreakdown: breakdown,
      financials,
      pros,
      cons,
    };

    if (detailCache.size >= 150) {
      const oldest = detailCache.keys().next().value;
      if (oldest) detailCache.delete(oldest);
    }
    detailCache.set(searchId, {
      data: detail,
      expiresAt: Date.now() + DETAIL_CACHE_DURATION,
    });

    return detail;
  } catch {
    return null;
  }
}

async function enrichIpoSubscriptions(ipos: IndianIpoItem[]) {
  const targets = ipos.filter(
    (item) => item.status === "open" || item.status === "closed"
  );
  // Fetch in bounded batches of 8 for Open & Closed IPOs
  for (let i = 0; i < targets.length; i += 8) {
    const chunk = targets.slice(i, i + 8);
    await Promise.all(
      chunk.map(async (ipo) => {
        const detail = await fetchIpoDetail(ipo.searchId);
        if (!detail) return;
        ipo.issueSizeCr = detail.issueSizeCr ?? ipo.issueSizeCr;
        ipo.sector = detail.sector ?? ipo.sector;
        ipo.registrar = detail.registrar ?? ipo.registrar;
        ipo.documentUrl = ipo.documentUrl ?? detail.documentUrl;
        if (detail.totalSubscriptionRate !== null) {
          ipo.totalSubscriptionRate = detail.totalSubscriptionRate;
        }
        if (detail.subscriptionBreakdown.length > 0) {
          ipo.subscriptionBreakdown = detail.subscriptionBreakdown;
        }
      })
    );
  }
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

  await enrichIpoSubscriptions(ipos);

  return {
    ipos,
    counts,
    updatedAt: new Date().toISOString(),
    source: "Groww Primary Market Feed (NSE / BSE IPOs)",
  };
}

export async function GET(request: Request) {
  let rlHeaders: HeadersInit | undefined;
  try {
    const { searchParams } = new URL(request.url);
    const slug = (searchParams.get("slug") || "").trim();
    const forceRefresh = searchParams.get("refresh") === "1";

    const isAdmin = forceRefresh && checkAdminAuth(request).authenticated;
    const rl = await guardEndpointRateLimit(request, {
      rules:
        forceRefresh && !isAdmin
          ? SECURITY_RATE_LIMIT_POLICIES.refreshIpo
          : SECURITY_RATE_LIMIT_POLICIES.marketPublic,
      customMessage: forceRefresh
        ? "IPO refresh rate limit exceeded. Please retry shortly."
        : "IPO data rate limit exceeded. Please retry shortly.",
    });
    if (!rl.ok) return rl.response;
    rlHeaders = rl.headers;

    if (slug) {
      const detail = await fetchIpoDetail(slug, forceRefresh);
      if (!detail) {
        return applyRateLimitHeaders(
          NextResponse.json(
            { error: "Unable to load detailed IPO prospectus & financials." },
            { status: 404 }
          ),
          rl.headers
        );
      }
      return applyRateLimitHeaders(NextResponse.json({ detail }), rl.headers);
    }

    if (!forceRefresh && cachedPayload && Date.now() < cachedPayload.expiresAt) {
      return applyRateLimitHeaders(
        NextResponse.json(cachedPayload.data),
        rl.headers
      );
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

    return applyRateLimitHeaders(NextResponse.json(payload), rl.headers);
  } catch (error) {
    if (cachedPayload) {
      const res = NextResponse.json(cachedPayload.data);
      return rlHeaders ? applyRateLimitHeaders(res, rlHeaders) : res;
    }
    return buildSanitizedErrorResponse(error, {
      fallbackMessage: "Unable to load Indian IPO data.",
      status: 502,
      headers: rlHeaders,
      logEvent: "api.ipo.error",
    });
  }
}

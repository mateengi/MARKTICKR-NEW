import { NextResponse } from "next/server";

export const runtime = "nodejs";

export type CountryMacroMetric = {
  iso3: string;
  name: string;
  inflationPct: number | null;
  inflationYear: string | null;
  gdpUsd: number | null;
  gdpYear: string | null;
  gdpGrowthPct: number | null;
  gdpGrowthYear: string | null;
};

type EconomyPayload = {
  countries: Record<string, CountryMacroMetric>;
  worldSummary: {
    worldGdpUsd: number | null;
    worldGdpYear: string | null;
    worldInflationPct: number | null;
    worldInflationYear: string | null;
    worldGdpGrowthPct: number | null;
  };
  updatedAt: string;
  source: string;
};

const CACHE_DURATION_MS = 6 * 60 * 60 * 1000;
let cachedEconomy: EconomyPayload | null = null;
let cachedAt = 0;

type WorldBankRow = {
  countryiso3code?: string;
  country?: { id?: string; value?: string };
  date?: string;
  value?: number | null;
};

async function fetchWorldBankIndicator(indicator: string): Promise<WorldBankRow[]> {
  const url = `https://api.worldbank.org/v2/country/all/indicator/${indicator}?mrnev=1&per_page=320&format=json`;
  const res = await fetch(url, {
    headers: { "User-Agent": "MARKTICKR/1.0" },
    cache: "no-store",
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) {
    throw new Error(`World Bank ${indicator} HTTP ${res.status}`);
  }
  const json = await res.json();
  return Array.isArray(json) && Array.isArray(json[1])
    ? (json[1] as WorldBankRow[])
    : [];
}

async function buildEconomyPayload(): Promise<EconomyPayload> {
  const [infRows, gdpRows, growthRows] = await Promise.all([
    fetchWorldBankIndicator("FP.CPI.TOTL.ZG"),
    fetchWorldBankIndicator("NY.GDP.MKTP.CD"),
    fetchWorldBankIndicator("NY.GDP.MKTP.KD.ZG"),
  ]);

  const map: Record<string, CountryMacroMetric> = {};

  const ensureEntry = (iso3: string, name: string): CountryMacroMetric => {
    if (!map[iso3]) {
      map[iso3] = {
        iso3,
        name,
        inflationPct: null,
        inflationYear: null,
        gdpUsd: null,
        gdpYear: null,
        gdpGrowthPct: null,
        gdpGrowthYear: null,
      };
    } else if (name && !map[iso3].name) {
      map[iso3].name = name;
    }
    return map[iso3];
  };

  for (const row of infRows) {
    const iso3 = (row.countryiso3code || "").trim().toUpperCase();
    if (!iso3 || row.value === null || row.value === undefined) continue;
    const val = Number(row.value);
    if (!Number.isFinite(val)) continue;
    const entry = ensureEntry(iso3, row.country?.value || iso3);
    entry.inflationPct = val;
    entry.inflationYear = row.date || null;
  }

  for (const row of gdpRows) {
    const iso3 = (row.countryiso3code || "").trim().toUpperCase();
    if (!iso3 || row.value === null || row.value === undefined) continue;
    const val = Number(row.value);
    if (!Number.isFinite(val) || val <= 0) continue;
    const entry = ensureEntry(iso3, row.country?.value || iso3);
    entry.gdpUsd = val;
    entry.gdpYear = row.date || null;
  }

  for (const row of growthRows) {
    const iso3 = (row.countryiso3code || "").trim().toUpperCase();
    if (!iso3 || row.value === null || row.value === undefined) continue;
    const val = Number(row.value);
    if (!Number.isFinite(val)) continue;
    const entry = ensureEntry(iso3, row.country?.value || iso3);
    entry.gdpGrowthPct = val;
    entry.gdpGrowthYear = row.date || null;
  }

  const world = map["WLD"];
  return {
    countries: map,
    worldSummary: {
      worldGdpUsd: world?.gdpUsd ?? null,
      worldGdpYear: world?.gdpYear ?? null,
      worldInflationPct: world?.inflationPct ?? null,
      worldInflationYear: world?.inflationYear ?? null,
      worldGdpGrowthPct: world?.gdpGrowthPct ?? null,
    },
    updatedAt: new Date().toISOString(),
    source: "World Bank Open Data",
  };
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const forceRefresh = searchParams.get("refresh") === "1";

    if (
      !forceRefresh &&
      cachedEconomy &&
      Date.now() - cachedAt < CACHE_DURATION_MS
    ) {
      return NextResponse.json(cachedEconomy, {
        headers: {
          "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=21600",
        },
      });
    }

    const payload = await buildEconomyPayload();
    cachedEconomy = payload;
    cachedAt = Date.now();

    return NextResponse.json(payload, {
      headers: forceRefresh
        ? { "Cache-Control": "no-store" }
        : {
            "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=21600",
          },
    });
  } catch (error) {
    console.error("Economy API error:", error);
    if (cachedEconomy) {
      return NextResponse.json(cachedEconomy);
    }
    return NextResponse.json(
      { error: "Unable to load global macro economy data" },
      { status: 502 }
    );
  }
}

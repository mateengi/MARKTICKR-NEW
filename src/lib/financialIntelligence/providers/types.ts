import type {
  BalanceSheetRecord,
  CashFlowRecord,
  ExchangeCode,
  IncomeStatementRecord,
  IndustryClass,
  ProviderHealthStatus,
  ValidationIssue,
} from "../types";

export interface ProviderFetchOutcome<T> {
  ok: boolean;
  data: T | null;
  status: number;
  latencyMs: number;
  error: string | null;
}

export interface StatementBundleResult {
  providerName: string;
  companyName?: string | null;
  exchange?: ExchangeCode | null;
  sector?: string | null;
  industry?: string | null;
  currency?: string | null;
  marketCap?: number | null;
  spotPrice?: number | null;
  sharesOutstanding?: number | null;
  fiscalYearEnd?: string | null;
  businessOverview?: string | null;
  cik?: string | null;
  isin?: string | null;
  bseCode?: string | null;
  nseSymbol?: string | null;
  cusip?: string | null;
  country?: string | null;
  ceo?: string | null;
  ipoDate?: string | null;
  isAdr?: boolean | null;
  accountingStandard?: "US-GAAP" | "IFRS" | "IND-AS" | "UNKNOWN";
  secFilingForms?: string[];
  logoUrl?: string | null;
  websiteDomain?: string | null;
  retrievedAt?: string | null;
  incomeStatements: IncomeStatementRecord[];
  balanceSheets: BalanceSheetRecord[];
  cashFlows: CashFlowRecord[];
  discrepancies?: ValidationIssue[];
}

const healthMap = new Map<string, ProviderHealthStatus>();

export function recordFiProviderHealth(update: ProviderHealthStatus) {
  healthMap.set(update.provider, update);
}

export function getFiProviderHealthReport(
  configuredFlags: Record<string, boolean>
): ProviderHealthStatus[] {
  const baseline: ProviderHealthStatus[] = [
    {
      provider: "FMP",
      configured: Boolean(configuredFlags.FMP),
      status: configuredFlags.FMP ? "healthy" : "unconfigured",
      lastLatencyMs: null,
      lastError: null,
      note: "US standardized annual & quarterly statements (limit=5 on starter plan); Indian statements require upgraded tier.",
    },
    {
      provider: "SEC EDGAR",
      configured: true,
      status: "healthy",
      lastLatencyMs: null,
      lastError: null,
      note: "Official US SEC 10-K & 10-Q XBRL company facts (10Y+ depth & filing verification).",
    },
    {
      provider: "Screener India",
      configured: true,
      status: "healthy",
      lastLatencyMs: null,
      lastError: null,
      note: "Indian consolidated/standalone NSE & BSE 12Y annual + 13Q P&L and balance-sheet schedules.",
    },
    {
      provider: "Yahoo Timeseries",
      configured: true,
      status: "healthy",
      lastLatencyMs: null,
      lastError: null,
      note: "Cross-market quarterly/annual Balance Sheet & Cash Flow complement for NSE/BSE & global ADRs.",
    },
    {
      provider: "EODHD",
      configured: Boolean(configuredFlags.EODHD),
      status: configuredFlags.EODHD ? "degraded" : "unconfigured",
      lastLatencyMs: null,
      lastError: null,
      note: "Alternative multi-exchange fundamentals adapter.",
    },
    {
      provider: "IndianAPI",
      configured: Boolean(configuredFlags.INDIANAPI),
      status: configuredFlags.INDIANAPI ? "degraded" : "unconfigured",
      lastLatencyMs: null,
      lastError: null,
      note: "Indian market specialist fundamentals adapter.",
    },
  ];

  return baseline.map((entry) => healthMap.get(entry.provider) ?? entry);
}

export function sanitizeProviderError(raw: unknown): string {
  const msg = raw instanceof Error ? raw.message : String(raw || "Provider error");
  return msg
    .replace(/apikey=[^&\s]+/gi, "apikey=[REDACTED]")
    .replace(/api_token=[^&\s]+/gi, "api_token=[REDACTED]")
    .replace(/x-api-key[:=\s]+[^\s,;]+/gi, "x-api-key=[REDACTED]")
    .slice(0, 180);
}

export async function fetchJsonWithRetry<T>(
  url: string,
  options: RequestInit & { timeoutMs?: number; retries?: number } = {}
): Promise<ProviderFetchOutcome<T>> {
  const timeoutMs = options.timeoutMs ?? 9000;
  const maxRetries = options.retries ?? 1;
  const started = Date.now();

  let lastStatus = 0;
  let lastError: string | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        ...options,
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
      lastStatus = res.status;

      if (res.status === 429 || res.status >= 500) {
        lastError = `HTTP ${res.status}`;
        if (attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
          continue;
        }
      }

      const text = await res.text();
      let parsed: T | null = null;
      try {
        parsed = JSON.parse(text) as T;
      } catch {
        parsed = null;
      }

      if (!res.ok) {
        return {
          ok: false,
          data: parsed,
          status: res.status,
          latencyMs: Date.now() - started,
          error: `HTTP ${res.status}`,
        };
      }

      return {
        ok: true,
        data: parsed,
        status: res.status,
        latencyMs: Date.now() - started,
        error: null,
      };
    } catch (err) {
      lastError = sanitizeProviderError(err);
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      }
    }
  }

  return {
    ok: false,
    data: null,
    status: lastStatus,
    latencyMs: Date.now() - started,
    error: lastError || "Network timeout",
  };
}

export function classifyIndustry(
  sector?: string | null,
  industry?: string | null,
  symbol?: string
): IndustryClass {
  const hay = `${sector || ""} ${industry || ""} ${symbol || ""}`.toLowerCase();
  if (
    /\b(bank|banks|banking|nbfc|insurance|credit services|mortgage|asset management|financial services|capital markets)\b/.test(
      hay
    ) ||
    /^(hdfcbank|icicibank|sbin|axisbank|kotakbank|indusindbk|bankbaroda|pnb|bajfinance|bajajfinsv|jpm|bac|wfc|c|gs|ms)(\.|$)/i.test(
      symbol || ""
    )
  ) {
    // Stock exchanges like BSE.NS / NASDAQ / NDAQ carry exchange fees & cash, not bank deposits
    if (/^(bse|mcx|cdsl|cams|ndaq|ice|cme)(\.|$)/i.test(symbol || "")) {
      return "industrial";
    }
    return "financial_institution";
  }
  return "industrial";
}

export function finiteOrNull(val: unknown): number | null {
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (typeof val === "string" && val.trim() !== "") {
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

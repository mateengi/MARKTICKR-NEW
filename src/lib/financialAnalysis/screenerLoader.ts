import {
  type StatementDataset,
  type StatementMatrix,
} from "./engine";

const SCREENER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
  Accept: "text/html,application/json",
};

interface ParsedSectionTable {
  headers: string[];
  rows: Record<string, Array<number | null>>;
}

function parseNumericCell(raw: string): number | null {
  const cleaned = raw.replace(/[,₹%\sCr]/gi, "").trim();
  if (!cleaned || cleaned === "-" || cleaned === "—") return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function parseTooltipCurrencyCr(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[,₹\sCr]/gi, "").trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function extractSectionTable(
  html: string,
  sectionId: string
): ParsedSectionTable {
  const match = html.match(
    new RegExp(`<section id="${sectionId}"[\\s\\S]*?<\\/section>`, "i")
  );
  if (!match) return { headers: [], rows: {} };

  const secHtml = match[0];
  const theadMatch = secHtml.match(/<thead[\s\S]*?<\/thead>/i);
  const headersRaw = theadMatch
    ? [...theadMatch[0].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((m) =>
        m[1]
          .replace(/&nbsp;/g, " ")
          .replace(/<[^>]+>/g, "")
          .replace(/\s+/g, " ")
          .trim()
      )
    : [];

  const rows: Record<string, Array<number | null>> = {};
  for (const tr of secHtml.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const tds = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
      m[1]
        .replace(/&nbsp;/g, " ")
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ")
        .trim()
    );
    if (tds.length <= 1) continue;
    const label = tds[0].replace(/\s*\+\s*$/, "").trim();
    if (!label) continue;
    rows[label] = tds.slice(1).map(parseNumericCell);
  }

  return {
    headers: headersRaw.slice(1),
    rows,
  };
}

type ScheduleMap = Record<string, Record<string, unknown>>;

async function fetchScreenerSchedule(
  companyId: string,
  parent: string,
  section: string,
  isConsolidated: boolean
): Promise<ScheduleMap> {
  try {
    const url = `https://www.screener.in/api/company/${companyId}/schedules/?parent=${encodeURIComponent(
      parent
    )}&section=${encodeURIComponent(section)}${
      isConsolidated ? "&consolidated=" : ""
    }`;
    const res = await fetch(url, {
      headers: SCREENER_HEADERS,
      cache: "no-store",
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return {};
    const json = (await res.json()) as unknown;
    return typeof json === "object" && json !== null
      ? (json as ScheduleMap)
      : {};
  } catch {
    return {};
  }
}

function getScheduleValue(
  schedule: ScheduleMap,
  rowKey: string,
  colHeader: string
): number | null {
  const row = schedule[rowKey];
  if (!row || typeof row !== "object") return null;

  // Screener puts rupee crore values inside "tooltips" for % rows like Material Cost %
  const tooltips = row.tooltips;
  if (tooltips && typeof tooltips === "object") {
    const tipVal = (tooltips as Record<string, unknown>)[colHeader];
    const parsedTip = parseTooltipCurrencyCr(tipVal);
    if (parsedTip !== null) return parsedTip;
  }

  return parseTooltipCurrencyCr(row[colHeader]);
}

function toScreenerSlug(rawSymbol: string): string {
  const bare = rawSymbol
    .trim()
    .toUpperCase()
    .replace(/^NSE:/, "")
    .replace(/^BSE:/, "")
    .replace(/\.(NS|BO)$/i, "");
  if (bare === "M&M") return "MM";
  return bare;
}

/**
 * Fetches official consolidated/standalone Indian multi-year 3-statement reports from Screener.in.
 */
export async function fetchScreenerIndiaStatements(
  rawSymbol: string
): Promise<{ dataset: StatementDataset | null; warnings: string[] }> {
  const slug = toScreenerSlug(rawSymbol);
  const symbol = `${slug}.NS`;
  if (!slug || !/^[A-Z0-9&-]{1,20}$/.test(slug)) {
    return { dataset: null, warnings: [] };
  }

  try {
    // Prefer consolidated filings; fall back to standalone if unavailable
    let html = "";
    let isConsolidated = true;

    const consRes = await fetch(
      `https://www.screener.in/company/${encodeURIComponent(slug)}/consolidated/`,
      {
        headers: SCREENER_HEADERS,
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      }
    );
    if (consRes.ok) {
      const candidateHtml = await consRes.text();
      const consPl = extractSectionTable(candidateHtml, "profit-loss");
      const consBs = extractSectionTable(candidateHtml, "balance-sheet");
      if (consPl.headers.length >= 3 && consBs.headers.length >= 3) {
        html = candidateHtml;
      }
    }

    if (!html) {
      isConsolidated = false;
      const stdRes = await fetch(
        `https://www.screener.in/company/${encodeURIComponent(slug)}/`,
        {
          headers: SCREENER_HEADERS,
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        }
      );
      if (!stdRes.ok) {
        return {
          dataset: null,
          warnings: [
            `Screener lookup failed for ${symbol} (HTTP ${stdRes.status}).`,
          ],
        };
      }
      html = await stdRes.text();
    }

    const companyId = html.match(/data-company-id="(\d+)"/)?.[1];
    if (!companyId) {
      return {
        dataset: null,
        warnings: [`Company ID not found on Screener for ${symbol}.`],
      };
    }

    const nameMatch = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const companyName = nameMatch
      ? nameMatch[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()
      : slug;

    const fvMatch = html.match(
      /Face Value[\s\S]*?<span class="number">([\d.]+)<\/span>/i
    );
    const faceValue = fvMatch ? Number(fvMatch[1]) : NaN;

    const pl = extractSectionTable(html, "profit-loss");
    const bs = extractSectionTable(html, "balance-sheet");
    const cf = extractSectionTable(html, "cash-flow");

    // Match fiscal annual headers (e.g. "Mar 2022" ... "Mar 2026") common to all 3 statements
    const fiscalPattern = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4}$/;
    const bsSet = new Set(bs.headers.filter((h) => fiscalPattern.test(h)));
    const cfSet = new Set(cf.headers.filter((h) => fiscalPattern.test(h)));
    const commonHeaders = pl.headers
      .filter((h) => fiscalPattern.test(h) && bsSet.has(h) && cfSet.has(h))
      .slice(-5);

    if (commonHeaders.length < 3) {
      return {
        dataset: null,
        warnings: [
          `Fewer than 3 aligned annual statements available on Screener for ${symbol}.`,
        ],
      };
    }

    // Fetch all 5 detailed financial schedules concurrently
    const [expSched, othAssetsSched, borSched, othLiabSched, cfInvSched] =
      await Promise.all([
        fetchScreenerSchedule(
          companyId,
          "Expenses",
          "profit-loss",
          isConsolidated
        ),
        fetchScreenerSchedule(
          companyId,
          "Other Assets",
          "balance-sheet",
          isConsolidated
        ),
        fetchScreenerSchedule(
          companyId,
          "Borrowings",
          "balance-sheet",
          isConsolidated
        ),
        fetchScreenerSchedule(
          companyId,
          "Other Liabilities",
          "balance-sheet",
          isConsolidated
        ),
        fetchScreenerSchedule(
          companyId,
          "Cash from Investing Activity",
          "cash-flow",
          isConsolidated
        ),
      ]);

    const years = commonHeaders.map((h) => `FY${h.slice(-4)}`);
    const warnings: string[] = [];

    const valFrom = (
      tbl: ParsedSectionTable,
      rowName: string,
      header: string
    ): number | null => {
      const idx = tbl.headers.indexOf(header);
      if (idx === -1) return null;
      const arr = tbl.rows[rowName];
      if (!arr || idx >= arr.length) return null;
      return arr[idx];
    };

    const rows: StatementMatrix = {
      Revenue: [],
      COGS: [],
      "Operating Income": [],
      "Interest Expense": [],
      "Net Income": [],
      Depreciation: [],
      Cash: [],
      Receivables: [],
      Inventory: [],
      "Current Assets": [],
      "PP&E": [],
      "Total Assets": [],
      "Current Liabilities": [],
      "Total Debt": [],
      "Total Liabilities": [],
      Equity: [],
      "Retained Earnings": [],
      Shares: [],
      "Operating Cash Flow": [],
      Capex: [],
    };

    let missingInterestYears = 0;
    let missingCapexYears = 0;

    for (const h of commonHeaders) {
      const sales = valFrom(pl, "Sales", h) ?? 0;
      const ebitda = valFrom(pl, "Operating Profit", h) ?? 0;
      const dep = Math.abs(valFrom(pl, "Depreciation", h) ?? 0);
      const interestRaw = valFrom(pl, "Interest", h);
      if (interestRaw === null) missingInterestYears += 1;
      const interest = Math.abs(interestRaw ?? 0);
      const netProfit = valFrom(pl, "Net Profit", h) ?? 0;
      const eps = valFrom(pl, "EPS in Rs", h);

      // Direct cost of goods/services: Material Cost for goods producers, Employee Cost for IT/services
      const matCost = getScheduleValue(expSched, "Material Cost %", h);
      const empCost = getScheduleValue(expSched, "Employee Cost %", h);
      const totalOpEx = Math.max(0, sales - ebitda);
      let cogs: number;
      if (matCost !== null && sales > 0 && matCost >= sales * 0.02) {
        cogs = matCost;
      } else if (empCost !== null && empCost > 0) {
        cogs = empCost;
      } else {
        cogs = totalOpEx;
      }

      // Screener Operating Profit is pre-depreciation (EBITDA), so EBIT = Operating Profit - Depreciation
      const ebit = Number((ebitda - dep).toFixed(2));

      const eqCap = valFrom(bs, "Equity Capital", h) ?? 0;
      const reserves = valFrom(bs, "Reserves", h) ?? 0;
      const borrowings = valFrom(bs, "Borrowings", h) ?? 0;
      const otherLiab = valFrom(bs, "Other Liabilities", h) ?? 0;
      const fixedAssets = valFrom(bs, "Fixed Assets", h) ?? 0;
      const cwip = valFrom(bs, "CWIP", h) ?? 0;
      const otherAssets = valFrom(bs, "Other Assets", h) ?? 0;
      const totalAssets = valFrom(bs, "Total Assets", h) ?? 0;

      const inv = getScheduleValue(othAssetsSched, "Inventories", h) ?? 0;
      const rec = getScheduleValue(othAssetsSched, "Trade receivables", h) ?? 0;
      const cash = getScheduleValue(othAssetsSched, "Cash Equivalents", h) ?? 0;

      const shortBorrowings =
        getScheduleValue(borSched, "Short term Borrowings", h) ?? 0;
      const payables = getScheduleValue(othLiabSched, "Trade Payables", h) ?? 0;
      const otherLiabItems =
        getScheduleValue(othLiabSched, "Other liability items", h) ?? 0;
      const nonControlling =
        getScheduleValue(othLiabSched, "Non controlling int", h) ?? 0;

      const currentLiab =
        payables > 0 || otherLiabItems > 0 || shortBorrowings > 0
          ? Number((shortBorrowings + payables + otherLiabItems).toFixed(2))
          : Math.max(0, Number((otherLiab - nonControlling).toFixed(2)));

      const ocf = valFrom(cf, "Cash from Operating Activity", h) ?? 0;
      const fcfRow = valFrom(cf, "Free Cash Flow", h);
      const capexRaw = getScheduleValue(cfInvSched, "Fixed assets purchased", h);
      let capex: number;
      if (capexRaw !== null) {
        capex = Math.abs(capexRaw);
      } else if (fcfRow !== null) {
        capex = Math.max(0, Number((ocf - fcfRow).toFixed(2)));
      } else {
        missingCapexYears += 1;
        capex = 0;
      }

      const shares =
        Number.isFinite(faceValue) && faceValue > 0 && eqCap > 0
          ? Number((eqCap / faceValue).toFixed(2))
          : eps && eps > 0
            ? Number((Math.abs(netProfit) / eps).toFixed(2))
            : eqCap;

      rows.Revenue.push(Number(sales.toFixed(2)));
      rows.COGS.push(Number(cogs.toFixed(2)));
      rows["Operating Income"].push(ebit);
      rows["Interest Expense"].push(Number(interest.toFixed(2)));
      rows["Net Income"].push(Number(netProfit.toFixed(2)));
      rows.Depreciation.push(Number(dep.toFixed(2)));
      rows.Cash.push(Number(cash.toFixed(2)));
      rows.Receivables.push(Number(rec.toFixed(2)));
      rows.Inventory.push(Number(inv.toFixed(2)));
      rows["Current Assets"].push(Number(otherAssets.toFixed(2)));
      rows["PP&E"].push(Number((fixedAssets + cwip).toFixed(2)));
      rows["Total Assets"].push(Number(totalAssets.toFixed(2)));
      rows["Current Liabilities"].push(currentLiab);
      rows["Total Debt"].push(Number(borrowings.toFixed(2)));
      rows["Total Liabilities"].push(Number((borrowings + otherLiab).toFixed(2)));
      rows.Equity.push(Number((eqCap + reserves).toFixed(2)));
      rows["Retained Earnings"].push(Number(reserves.toFixed(2)));
      rows.Shares.push(shares);
      rows["Operating Cash Flow"].push(Number(ocf.toFixed(2)));
      rows.Capex.push(Number(capex.toFixed(2)));
    }

    if (missingInterestYears > 0) {
      warnings.push(
        `Screener omitted "Interest" in ${missingInterestYears} year(s) for ${symbol}.`
      );
    }
    if (missingCapexYears > 0) {
      warnings.push(
        `Screener omitted "Fixed assets purchased" in ${missingCapexYears} year(s) for ${symbol}.`
      );
    }

    // Sanity check core series populated
    if (
      rows.Revenue.every((v) => v === 0) ||
      rows["Total Assets"].every((v) => v === 0)
    ) {
      return {
        dataset: null,
        warnings: [`Screener core statements were empty for ${symbol}.`],
      };
    }

    return {
      dataset: {
        companyName,
        symbol,
        currencyUnit: "INR Crores",
        years,
        source: isConsolidated
          ? "Screener.in Consolidated Filings (NSE/BSE)"
          : "Screener.in Standalone Filings (NSE/BSE)",
        warnings,
        rows,
      },
      warnings,
    };
  } catch {
    return {
      dataset: null,
      warnings: [`Screener request unavailable for ${symbol}.`],
    };
  }
}

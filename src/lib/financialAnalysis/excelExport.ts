import ExcelJS from "exceljs";
import {
  REQUIRED_LINE_ITEMS,
  StatementValidationError,
  type RequiredLineItem,
  type StatementAnalysisReport,
  type StatementDataset,
  type StatementMatrix,
} from "./engine";

function sanitizeExcelText(value: string): string {
  const trimmed = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(trimmed)) {
    return `'${trimmed}`;
  }
  return trimmed;
}

function parseNumericCell(raw: unknown): number {
  if (typeof raw === "number") return raw;
  if (typeof raw === "string") {
    const cleaned = raw.replace(/[$,₹€£\s]/g, "").replace(/,/g, "");
    if (!cleaned) return Number.NaN;
    // Handle accounting negative format like (125.4)
    const parenMatch = /^\((.+)\)$/.exec(cleaned);
    const numStr = parenMatch ? `-${parenMatch[1]}` : cleaned;
    const n = Number(numStr);
    return Number.isFinite(n) ? n : Number.NaN;
  }
  return Number.NaN;
}

function buildDatasetFromGrid(
  headers: string[],
  rowMap: Map<string, number[]>,
  meta?: { companyName?: string; currencyUnit?: string }
): StatementDataset {
  const years = headers.map((h) => h.trim()).filter(Boolean);
  if (years.length < 2) {
    throw new StatementValidationError(
      "INVALID_DIMENSIONS",
      "Expected at least 2 fiscal-year columns (oldest to newest)."
    );
  }

  const missing: string[] = [];
  const rows = {} as StatementMatrix;

  for (const item of REQUIRED_LINE_ITEMS) {
    const match = rowMap.get(item.toLowerCase());
    if (!match) {
      missing.push(item);
    } else {
      rows[item] = match;
    }
  }

  if (missing.length > 0) {
    throw new StatementValidationError(
      "MISSING_LINE_ITEMS",
      `Missing line items: ${missing.join(", ")}`,
      missing
    );
  }

  return {
    companyName: meta?.companyName?.trim() || "Uploaded Company",
    currencyUnit: meta?.currencyUnit?.trim() || "Reported Units",
    years,
    source: "Uploaded Statements (CSV / Excel)",
    rows,
  };
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

/**
 * Parses CSV matching layout:
 * Line item,FY2022,FY2023,...
 */
export function parseStatementsCsv(
  csvText: string,
  meta?: { companyName?: string; currencyUnit?: string }
): StatementDataset {
  const lines = csvText
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    throw new StatementValidationError(
      "INVALID_DIMENSIONS",
      "CSV file is empty or missing data rows."
    );
  }

  const headerCells = splitCsvLine(lines[0]);
  const years = headerCells.slice(1);
  const rowMap = new Map<string, number[]>();

  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const label = cells[0]?.trim();
    if (!label) continue;
    const nums = years.map((_, idx) => parseNumericCell(cells[idx + 1]));
    rowMap.set(label.toLowerCase(), nums);
  }

  return buildDatasetFromGrid(years, rowMap, meta);
}

/**
 * Parses XLSX/Excel workbook matching layout:
 * Line item | FY2022 | FY2023 | ...
 */
export async function parseStatementsXlsxBuffer(
  buffer: ArrayBuffer | Uint8Array | Buffer,
  meta?: { companyName?: string; currencyUnit?: string }
): Promise<StatementDataset> {
  const wb = new ExcelJS.Workbook();
  const nodeBuf = Buffer.isBuffer(buffer)
    ? buffer
    : buffer instanceof Uint8Array
      ? Buffer.from(buffer)
      : Buffer.from(new Uint8Array(buffer));
  await wb.xlsx.load(nodeBuf as unknown as Parameters<typeof wb.xlsx.load>[0]);

  const sheet =
    wb.getWorksheet("Statements") ?? wb.worksheets[0];
  if (!sheet || sheet.rowCount < 2) {
    throw new StatementValidationError(
      "INVALID_DIMENSIONS",
      "Excel workbook does not contain a readable Statements sheet."
    );
  }

  const headerRow = sheet.getRow(1);
  const headers: string[] = [];
  for (let c = 2; c <= sheet.columnCount; c += 1) {
    const val = headerRow.getCell(c).value;
    const text =
      typeof val === "object" && val !== null && "text" in val
        ? String(val.text)
        : String(val ?? "").trim();
    if (text) headers.push(text);
  }

  const rowMap = new Map<string, number[]>();
  for (let r = 2; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const rawLabel = row.getCell(1).value;
    const label = String(rawLabel ?? "").trim();
    if (!label) continue;

    const nums: number[] = [];
    for (let c = 2; c < 2 + headers.length; c += 1) {
      const cell = row.getCell(c);
      const val =
        typeof cell.value === "object" &&
        cell.value !== null &&
        "result" in cell.value
          ? cell.value.result
          : cell.value;
      nums.push(parseNumericCell(val));
    }
    rowMap.set(label.toLowerCase(), nums);
  }

  return buildDatasetFromGrid(headers, rowMap, meta);
}

function styleHeaderRow(row: ExcelJS.Row) {
  row.height = 24;
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF0F172A" },
    };
    cell.alignment = { vertical: "middle", horizontal: "left" };
    cell.border = {
      bottom: { style: "thin", color: { argb: "FF38BDF8" } },
    };
  });
}

function autoFitSheet(sheet: ExcelJS.Worksheet, minWidth = 14, maxWidth = 54) {
  sheet.columns.forEach((col) => {
    let maxLen = minWidth;
    col.eachCell?.({ includeEmpty: false }, (cell) => {
      const len = String(cell.value ?? "").length + 3;
      if (len > maxLen) maxLen = len;
    });
    col.width = Math.min(maxWidth, maxLen);
  });
}

/**
 * Generates a styled multi-tab Excel (.xlsx) report matching Project 2 sheets:
 * Statements, Ratios, YoY growth, Scores, Red flags.
 */
export async function exportFinancialAnalysisWorkbook(
  report: StatementAnalysisReport
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "MARKTICKR Automated Financial Statement Analysis Engine";
  wb.created = new Date();

  const { dataset, ratios, yoyGrowth, cagr, altmanZ, piotroski, redFlags } =
    report;
  const years = dataset.years;

  // 1. Statements sheet
  const stSheet = wb.addWorksheet("Statements");
  stSheet.views = [{ state: "frozen", xSplit: 1, ySplit: 1 }];
  stSheet.addRow(["Line item", ...years]);
  styleHeaderRow(stSheet.getRow(1));

  for (const item of REQUIRED_LINE_ITEMS) {
    const vals = dataset.rows[item as RequiredLineItem];
    const row = stSheet.addRow([item, ...vals]);
    for (let c = 2; c <= years.length + 1; c += 1) {
      row.getCell(c).numFmt = "#,##0.0";
      row.getCell(c).alignment = { horizontal: "right" };
    }
  }
  stSheet.addRow([]);
  stSheet.addRow(["Company", sanitizeExcelText(dataset.companyName)]);
  stSheet.addRow(["Units", sanitizeExcelText(dataset.currencyUnit)]);
  stSheet.addRow([
    "Balance Check",
    report.balanceChecks.every((b) => b.balanced)
      ? "PASS (Assets = Liabilities + Equity within 1%)"
      : "FAIL",
  ]);
  autoFitSheet(stSheet);

  // 2. Ratios sheet
  const ratioSheet = wb.addWorksheet("Ratios");
  ratioSheet.views = [{ state: "frozen", xSplit: 1, ySplit: 1 }];
  ratioSheet.addRow(["Ratio", "Category", "Formula", ...years]);
  styleHeaderRow(ratioSheet.getRow(1));

  for (const rowDef of ratios) {
    const row = ratioSheet.addRow([
      rowDef.label,
      rowDef.category,
      rowDef.formula,
      ...rowDef.values.map((v) => (v === null ? null : Number(v.toFixed(4)))),
    ]);
    for (let c = 4; c <= years.length + 3; c += 1) {
      const cell = row.getCell(c);
      if (cell.value !== null) {
        cell.numFmt =
          rowDef.format === "pct"
            ? "0.0%"
            : rowDef.format === "multiple"
              ? '0.00"x"'
              : rowDef.format === "days"
                ? '0.0" d"'
                : "#,##0.0";
        cell.alignment = { horizontal: "right" };
      }
    }
  }
  autoFitSheet(ratioSheet);

  // 3. YoY growth sheet
  const growthSheet = wb.addWorksheet("YoY growth");
  growthSheet.views = [{ state: "frozen", xSplit: 1, ySplit: 1 }];
  growthSheet.addRow(["Line item", ...years]);
  styleHeaderRow(growthSheet.getRow(1));

  for (const g of yoyGrowth) {
    const row = growthSheet.addRow([
      g.lineItem,
      ...g.yoy.map((v) => (v === null ? null : Number(v.toFixed(4)))),
    ]);
    for (let c = 2; c <= years.length + 1; c += 1) {
      const cell = row.getCell(c);
      if (cell.value !== null) {
        cell.numFmt = "0.0%";
        cell.alignment = { horizontal: "right" };
      }
    }
  }
  growthSheet.addRow([]);
  const revCagrRow = growthSheet.addRow([
    `Revenue ${cagr.periods}-Year CAGR`,
    cagr.revenue !== null ? Number(cagr.revenue.toFixed(4)) : null,
  ]);
  if (cagr.revenue !== null) revCagrRow.getCell(2).numFmt = "0.0%";
  const niCagrRow = growthSheet.addRow([
    `Net Income ${cagr.periods}-Year CAGR`,
    cagr.netIncome !== null ? Number(cagr.netIncome.toFixed(4)) : null,
  ]);
  if (cagr.netIncome !== null) niCagrRow.getCell(2).numFmt = "0.0%";
  autoFitSheet(growthSheet);

  // 4. Scores sheet
  const scoreSheet = wb.addWorksheet("Scores");
  scoreSheet.addRow([
    "Fiscal Year",
    "Altman Z (Book Equity)",
    "Altman Zone",
    "Piotroski F (0-9)",
    "Piotroski Band",
    "WC/TA",
    "RE/TA",
    "EBIT/TA",
    "Equity/TL",
    "Sales/TA",
  ]);
  styleHeaderRow(scoreSheet.getRow(1));

  const pioByYear = new Map(piotroski.map((p) => [p.year, p]));
  for (const z of altmanZ) {
    const pio = pioByYear.get(z.year);
    const row = scoreSheet.addRow([
      z.year,
      Number(z.zScore.toFixed(2)),
      z.zone,
      pio ? pio.score : null,
      pio ? pio.band : "Base Year",
      Number(z.x1WorkingCapitalToAssets.toFixed(4)),
      Number(z.x2RetainedEarningsToAssets.toFixed(4)),
      Number(z.x3EbitToAssets.toFixed(4)),
      Number(z.x4BookEquityToLiabilities.toFixed(4)),
      Number(z.x5SalesToAssets.toFixed(4)),
    ]);
    row.getCell(2).numFmt = "0.00";
    if (z.zone === "Distress") {
      row.getCell(3).font = { bold: true, color: { argb: "FFDC2626" } };
    } else if (z.zone === "Safe") {
      row.getCell(3).font = { bold: true, color: { argb: "FF059669" } };
    }
  }
  scoreSheet.addRow([]);
  scoreSheet.addRow([
    "Methodology Note",
    "Altman Z uses Book Equity in the 4th term (0.6 * Equity / Total Liabilities) so analysis requires only the 3 financial statements.",
  ]);
  autoFitSheet(scoreSheet);

  // 5. Red flags sheet
  const flagSheet = wb.addWorksheet("Red flags");
  flagSheet.addRow([
    "Rule ID",
    "Severity",
    "Flag Title",
    "Threshold Rule",
    "Measured",
    "Plain-English Alert",
    "Interviewer Explanation",
  ]);
  styleHeaderRow(flagSheet.getRow(1));

  if (redFlags.length === 0) {
    flagSheet.addRow([
      "NONE",
      "clean",
      "No Red Flags Triggered",
      "All 9 quality, liquidity, leverage, and Altman rules passed",
      "-",
      "None triggered",
      "Statements balanced and key margins, cash conversion, working capital, and solvency stayed healthy.",
    ]);
  } else {
    for (const f of redFlags) {
      const row = flagSheet.addRow([
        f.id,
        f.severity.toUpperCase(),
        sanitizeExcelText(f.title),
        sanitizeExcelText(f.rule),
        sanitizeExcelText(f.observed),
        sanitizeExcelText(f.message),
        sanitizeExcelText(f.interviewNote),
      ]);
      row.getCell(2).font = {
        bold: true,
        color: { argb: f.severity === "critical" ? "FFDC2626" : "FFD97706" },
      };
    }
  }
  autoFitSheet(flagSheet);

  const out = await wb.xlsx.writeBuffer();
  return Buffer.isBuffer(out) ? out : Buffer.from(out);
}

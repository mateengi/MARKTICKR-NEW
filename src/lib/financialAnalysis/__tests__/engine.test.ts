import assert from "node:assert/strict";
import { describe, it } from "node:test";
import ExcelJS from "exceljs";
import { GET as financialsGet, POST as financialsPost } from "../../../app/api/financials/route";
import { POST as financialsExportPost } from "../../../app/api/financials/export/route";
import {
  analyzeFinancialStatements,
  checkBalance,
  generateSampleStatements,
  StatementValidationError,
} from "../engine";
import {
  exportFinancialAnalysisWorkbook,
  parseStatementsCsv,
  parseStatementsXlsxBuffer,
} from "../excelExport";

describe("Project 2 — Automated Financial Statement Analysis Engine", () => {
  it("test_unbalanced_sheet_is_caught: detects Total Assets != Liabilities + Equity (>1%) and stops analysis", () => {
    const broken = generateSampleStatements(false);
    // Corrupt FY2025 Total Assets by +50 (well over 1% tolerance)
    broken.rows["Total Assets"][3] += 50;

    const checks = checkBalance(broken, 0.01);
    assert.equal(checks[3].balanced, false);
    assert.ok(checks[3].gap >= 49.9);

    assert.throws(
      () => analyzeFinancialStatements(broken),
      (err: unknown) =>
        err instanceof StatementValidationError &&
        err.code === "UNBALANCED_SHEET" &&
        err.message.includes("FY2025")
    );
  });

  it("test_missing_line_item_errors: raises explicit error naming the missing row", () => {
    const ds = generateSampleStatements(false);
    const partialRows = { ...ds.rows } as Record<string, number[]>;
    delete partialRows["Interest Expense"];
    delete partialRows.Capex;

    assert.throws(
      () =>
        analyzeFinancialStatements({
          ...ds,
          rows: partialRows as typeof ds.rows,
        }),
      (err: unknown) =>
        err instanceof StatementValidationError &&
        err.code === "MISSING_LINE_ITEMS" &&
        err.message.includes("Interest Expense") &&
        err.message.includes("Capex")
    );
  });

  it("test_healthy_has_no_flags_troubled_has_many: reproduces Project 2 benchmark scores and red flags", () => {
    const healthy = analyzeFinancialStatements(generateSampleStatements(false));
    const healthyLatestPio = healthy.piotroski[healthy.piotroski.length - 1];
    const healthyLatestZ = healthy.altmanZ[healthy.altmanZ.length - 1];

    assert.ok(Math.abs((healthy.cagr.revenue ?? 0) - 0.0902) < 0.002);
    assert.equal(healthyLatestPio.score, 8);
    assert.ok(Math.abs(healthyLatestZ.zScore - 3.7) < 0.05);
    assert.equal(healthy.redFlags.length, 0);

    const troubled = analyzeFinancialStatements(generateSampleStatements(true));
    const troubledLatestPio = troubled.piotroski[troubled.piotroski.length - 1];
    const troubledLatestZ = troubled.altmanZ[troubled.altmanZ.length - 1];

    assert.equal(troubledLatestPio.score, 3);
    assert.ok(Math.abs(troubledLatestZ.zScore - 3.13) < 0.05);
    assert.ok(troubled.redFlags.length >= 6);

    for (const p of [...healthy.piotroski, ...troubled.piotroski]) {
      assert.ok(p.score >= 0 && p.score <= 9);
      assert.equal(p.tests.length, 9);
    }
  });

  it("test_ratio_hand_check: matches exact hand-calculated formulas using average balances", () => {
    const ds = generateSampleStatements(false);
    const report = analyzeFinancialStatements(ds);
    const byId = new Map(report.ratios.map((r) => [r.id, r]));

    assert.equal(report.ratios.length, 13);

    // Check FY2026 (index 4 vs index 3)
    const rev4 = ds.rows.Revenue[4];
    const cogs4 = ds.rows.COGS[4];
    const ebit4 = ds.rows["Operating Income"][4];
    const int4 = ds.rows["Interest Expense"][4];
    const ni4 = ds.rows["Net Income"][4];
    const rec4 = ds.rows.Receivables[4];
    const inv4 = ds.rows.Inventory[4];
    const ca4 = ds.rows["Current Assets"][4];
    const cl4 = ds.rows["Current Liabilities"][4];
    const debt4 = ds.rows["Total Debt"][4];
    const ocf4 = ds.rows["Operating Cash Flow"][4];
    const capex4 = ds.rows.Capex[4];
    const avgEq4 = (ds.rows.Equity[4] + ds.rows.Equity[3]) / 2;
    const avgTa4 =
      (ds.rows["Total Assets"][4] + ds.rows["Total Assets"][3]) / 2;

    assert.ok(Math.abs((byId.get("gross_margin")!.values[4] ?? 0) - (1 - cogs4 / rev4)) < 1e-9);
    assert.ok(Math.abs((byId.get("operating_margin")!.values[4] ?? 0) - ebit4 / rev4) < 1e-9);
    assert.ok(Math.abs((byId.get("net_margin")!.values[4] ?? 0) - ni4 / rev4) < 1e-9);
    assert.ok(Math.abs((byId.get("roe")!.values[4] ?? 0) - ni4 / avgEq4) < 1e-9);
    assert.ok(Math.abs((byId.get("roa")!.values[4] ?? 0) - ni4 / avgTa4) < 1e-9);
    assert.equal(byId.get("roe")!.values[0], null); // Year 0 average balance is undefined
    assert.ok(Math.abs((byId.get("current_ratio")!.values[4] ?? 0) - ca4 / cl4) < 1e-9);
    assert.ok(Math.abs((byId.get("debt_to_equity")!.values[4] ?? 0) - debt4 / ds.rows.Equity[4]) < 1e-9);
    assert.ok(Math.abs((byId.get("interest_coverage")!.values[4] ?? 0) - ebit4 / int4) < 1e-9);
    assert.ok(Math.abs((byId.get("dso_days")!.values[4] ?? 0) - (rec4 / rev4) * 365) < 1e-9);
    assert.ok(Math.abs((byId.get("dio_days")!.values[4] ?? 0) - (inv4 / cogs4) * 365) < 1e-9);
    assert.ok(Math.abs((byId.get("asset_turnover")!.values[4] ?? 0) - rev4 / avgTa4) < 1e-9);
    assert.ok(Math.abs((byId.get("cash_conversion")!.values[4] ?? 0) - ocf4 / ni4) < 1e-9);
    assert.ok(Math.abs((byId.get("free_cash_flow")!.values[4] ?? 0) - (ocf4 - capex4)) < 1e-9);
  });

  it("parses CSV & exports a valid 5-sheet Excel (.xlsx) workbook with roundtrip reload", async () => {
    const troubled = generateSampleStatements(true);
    const report = analyzeFinancialStatements(troubled);
    const xlsxBuf = await exportFinancialAnalysisWorkbook(report);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxBuf as unknown as Parameters<typeof wb.xlsx.load>[0]);
    assert.deepEqual(
      wb.worksheets.map((w) => w.name),
      ["Statements", "Ratios", "YoY growth", "Scores", "Red flags"]
    );

    const csvLines = [
      ["Line item", ...troubled.years].join(","),
      ...Object.entries(troubled.rows).map(([k, vals]) =>
        [k, ...vals].join(",")
      ),
    ].join("\n");
    const csvParsed = parseStatementsCsv(csvLines, { companyName: "CSV Test Co" });
    const csvReport = analyzeFinancialStatements(csvParsed);
    assert.equal(csvReport.redFlags.length, report.redFlags.length);

    // Roundtrip re-import from exported Statements worksheet
    const xlsxParsed = await parseStatementsXlsxBuffer(xlsxBuf, {
      companyName: "XLSX Reimport",
    });
    const reReport = analyzeFinancialStatements(xlsxParsed);
    assert.equal(reReport.piotroski[reReport.piotroski.length - 1].score, 3);
  });

  it("integrates /api/financials and /api/financials/export routes with strict validation", async () => {
    const getRes = await financialsGet(
      new Request("http://localhost:3000/api/financials?preset=troubled")
    );
    assert.equal(getRes.status, 200);
    const getJson = (await getRes.json()) as {
      ok: boolean;
      report: { redFlags: unknown[] };
    };
    assert.equal(getJson.ok, true);
    assert.ok(getJson.report.redFlags.length >= 6);

    const broken = generateSampleStatements(false);
    broken.rows["Total Assets"][2] += 100;
    const badPostRes = await financialsPost(
      new Request("http://localhost:3000/api/financials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dataset: broken }),
      })
    );
    assert.equal(badPostRes.status, 422);

    const exportRes = await financialsExportPost(
      new Request("http://localhost:3000/api/financials/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preset: "healthy" }),
      })
    );
    assert.equal(exportRes.status, 200);
    assert.equal(
      exportRes.headers.get("content-type"),
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    const ab = await exportRes.arrayBuffer();
    assert.ok(ab.byteLength > 2000);
  });
});

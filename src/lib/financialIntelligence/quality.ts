import type {
  BalanceSheetRecord,
  CashFlowRecord,
  DataFreshnessSummary,
  DataQualityDimension,
  DataQualityReport,
  IncomeStatementRecord,
  IndustryClass,
  StatementPeriodMeta,
  ValidationIssue,
  ValidationSummary,
} from "./types";

function clampScore(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function scoreToStatus(score: number, hasData = true): DataQualityDimension["status"] {
  if (!hasData) return "unavailable";
  if (score >= 80) return "good";
  if (score >= 55) return "warning";
  return "critical";
}

function gradeFromScore(score: number): DataQualityReport["grade"] {
  if (score >= 85) return "A";
  if (score >= 70) return "B";
  if (score >= 55) return "C";
  if (score >= 40) return "D";
  return "F";
}

function collectProvenanceStats(
  income: IncomeStatementRecord[],
  balance: BalanceSheetRecord[],
  cashFlow: CashFlowRecord[]
): { populatedCount: number; attributedCount: number; provenanceCoveragePct: number } {
  const skipKeys = new Set<keyof StatementPeriodMeta | string>([
    "periodKey",
    "label",
    "fiscalYear",
    "calendarYear",
    "fiscalPeriod",
    "periodType",
    "reportDate",
    "periodStartDate",
    "periodEndDate",
    "periodDurationDays",
    "fiscalYearEnd",
    "accountingStandard",
    "filingDate",
    "acceptedDate",
    "currency",
    "reportedUnit",
    "classification",
    "restated",
    "sourceProvider",
    "sourceUrl",
    "consolidationType",
    "unitScale",
    "retrievedAt",
    "dataQualityStatus",
    "derivedFrom",
    "fieldProvenance",
  ]);

  let populated = 0;
  let attributed = 0;

  const inspectList = (rows: Array<StatementPeriodMeta & Record<string, unknown>>) => {
    for (const row of rows.slice(0, 5)) {
      const prov = row.fieldProvenance ?? {};
      for (const [key, val] of Object.entries(row)) {
        if (skipKeys.has(key)) continue;
        if (typeof val === "number" && Number.isFinite(val)) {
          populated += 1;
          if (prov[key] && prov[key].provider) {
            attributed += 1;
          }
        }
      }
    }
  };

  inspectList(income as unknown as Array<StatementPeriodMeta & Record<string, unknown>>);
  inspectList(balance as unknown as Array<StatementPeriodMeta & Record<string, unknown>>);
  inspectList(cashFlow as unknown as Array<StatementPeriodMeta & Record<string, unknown>>);

  const pct = populated > 0 ? Number(((attributed / populated) * 100).toFixed(1)) : 0;
  return { populatedCount: populated, attributedCount: attributed, provenanceCoveragePct: pct };
}

/**
 * Evaluates institutional financial statement & market data quality across 8 explainable,
 * weighted dimensions summing cleanly to 100 points. Reproducible given fixed inputs & reference time.
 */
export function evaluateDataQuality(params: {
  incomeStatements: IncomeStatementRecord[];
  balanceSheets: BalanceSheetRecord[];
  cashFlows: CashFlowRecord[];
  industryClass: IndustryClass;
  statementProvider: string;
  freshness: DataFreshnessSummary;
  validation: ValidationSummary;
  discrepancies: ValidationIssue[];
  spotPrice: number | null;
  evaluatedAt?: string;
  referenceTimeMs?: number;
}): DataQualityReport {
  const {
    incomeStatements,
    balanceSheets,
    cashFlows,
    industryClass,
    statementProvider,
    freshness,
    validation,
    discrepancies,
    spotPrice,
  } = params;

  const nowMs = params.referenceTimeMs ?? Date.now();
  const evaluatedAt = params.evaluatedAt ?? new Date(nowMs).toISOString();
  const isBank = industryClass === "financial_institution";
  const hasAnyStmt =
    incomeStatements.length > 0 || balanceSheets.length > 0 || cashFlows.length > 0;

  const warnings: string[] = validation.issues
    .filter((i) => i.severity === "warning")
    .map((i) => `${i.periodLabel}: ${i.message}`);
  const errors: string[] = validation.issues
    .filter((i) => i.severity === "error")
    .map((i) => `${i.periodLabel}: ${i.message}`);

  const sources = Array.from(
    new Set(
      [
        ...incomeStatements.map((r) => r.sourceProvider),
        ...balanceSheets.map((r) => r.sourceProvider),
        ...cashFlows.map((r) => r.sourceProvider),
        freshness.marketQuoteSource,
      ].filter((s): s is string => Boolean(s && s !== "Unavailable"))
    )
  );

  // 1. Provider reliability & source identity (15%)
  let providerScore = 0;
  const provDetails: string[] = [];
  if (hasAnyStmt) {
    const sp = statementProvider.toLowerCase();
    if (sp.includes("sec edgar") && sp.includes("fmp")) {
      providerScore = 98;
      provDetails.push("Primary standardized FMP statements cross-verified against audited SEC EDGAR XBRL.");
    } else if (sp.includes("sec edgar")) {
      providerScore = 96;
      provDetails.push("Direct official SEC EDGAR XBRL filing feed.");
    } else if (sp.includes("fmp")) {
      providerScore = 88;
      provDetails.push("Standardized FMP API (single primary source without live SEC match).");
    } else if (sp.includes("screener") && sp.includes("consolidated")) {
      providerScore = 85;
      provDetails.push("Screener.in consolidated Indian regulatory filings (+ Yahoo Timeseries where blended).");
    } else if (sp.includes("screener")) {
      providerScore = 76;
      provDetails.push("Screener.in standalone Indian filings.");
    } else if (sp.includes("yahoo")) {
      providerScore = 66;
      provDetails.push("Secondary Yahoo Finance exchange timeseries fallback only.");
    } else {
      providerScore = 50;
      provDetails.push(`Unclassified source: ${statementProvider}.`);
    }
    const latestMeta = incomeStatements[0] ?? balanceSheets[0] ?? cashFlows[0];
    if (!latestMeta?.sourceUrl) {
      providerScore -= 5;
      provDetails.push("Filing/source URL missing on latest statement row.");
    }
    if (!latestMeta?.filingDate) {
      providerScore -= 5;
      provDetails.push("Exact regulatory filing date unavailable on latest row (period end date used).");
    }
    providerScore = clampScore(providerScore);
  } else {
    provDetails.push("No verified financial statements available from configured providers.");
  }

  // 2. Data freshness (10%)
  let freshnessScore = 0;
  const freshDetails: string[] = [];
  if (hasAnyStmt) {
    const latestDateStr = freshness.latestReportDate;
    const latestMs = latestDateStr ? Date.parse(latestDateStr) : NaN;
    if (Number.isFinite(latestMs)) {
      const ageDays = Math.max(0, (nowMs - latestMs) / 86_400_000);
      const isQuarterly = (incomeStatements[0] ?? balanceSheets[0])?.periodType === "quarterly";
      const softWindow = isQuarterly ? 135 : 400;
      const hardWindow = isQuarterly ? 240 : 560;
      if (ageDays <= softWindow) {
        freshnessScore = 100;
      } else if (ageDays <= hardWindow) {
        freshnessScore = 78;
        freshDetails.push(`Latest report (${latestDateStr}) is ${Math.round(ageDays)}d old.`);
      } else {
        freshnessScore = clampScore(65 - Math.floor((ageDays - hardWindow) / 60) * 10);
        warnings.push(`Stale reporting period: latest statement (${latestDateStr}) is ${Math.round(ageDays)}d old.`);
        freshDetails.push(`Report age ${Math.round(ageDays)}d exceeds standard filing cycle.`);
      }
    } else {
      freshnessScore = 30;
      freshDetails.push("Latest report date missing or unparseable.");
    }

    if (freshness.fundamentalRetrievedAt) {
      const fMs = Date.parse(freshness.fundamentalRetrievedAt);
      const fAgeDays = Number.isFinite(fMs) ? (nowMs - fMs) / 86_400_000 : Infinity;
      if (fAgeDays > 7) {
        freshnessScore = Math.min(freshnessScore, 60);
        freshDetails.push(`Statement payload retrieved ${Math.round(fAgeDays)}d ago (>7d cache staleness threshold).`);
        warnings.push("Fundamental statement retrieval timestamp exceeds 7 days.");
      }
    }

    if (spotPrice !== null && freshness.marketQuoteRetrievedAt) {
      const qMs = Date.parse(freshness.marketQuoteRetrievedAt);
      const qAgeHrs = Number.isFinite(qMs) ? (nowMs - qMs) / 3_600_000 : Infinity;
      if (qAgeHrs > 72) {
        freshnessScore = Math.min(freshnessScore, 55);
        freshDetails.push(`Market quote is ${Math.round(qAgeHrs)}h old (>72h staleness threshold).`);
        warnings.push("Market quote age exceeds 72 hours; trailing valuation multiples suppressed or flagged.");
      } else {
        freshDetails.push(`Live/session quote retrieved ${Math.max(0, Math.round(qAgeHrs * 10) / 10)}h ago (${freshness.marketQuoteSource || "Exchange"}).`);
      }
    } else {
      freshnessScore = Math.min(freshnessScore, 75);
      freshDetails.push("Live market spot quote unavailable; valuation multiples withheld.");
    }
  } else {
    freshDetails.push("No financial statements to evaluate freshness.");
  }

  // 3. Field-level provenance completeness (15%)
  const provStats = collectProvenanceStats(incomeStatements, balanceSheets, cashFlows);
  const provCompletenessScore = hasAnyStmt ? clampScore(provStats.provenanceCoveragePct) : 0;
  const provCompDetails = [
    `${provStats.attributedCount}/${provStats.populatedCount} populated numeric fields carry FieldProvenanceEntry attribution (${provStats.provenanceCoveragePct}%).`,
  ];

  // 4. Statement & metric completeness (20%)
  const latestInc = incomeStatements[0];
  const latestBs = balanceSheets[0];
  const latestCf = cashFlows[0];

  const reqIncFields: Array<keyof IncomeStatementRecord> = isBank
    ? ["revenue", "ebit", "incomeBeforeTax", "incomeTax", "netIncome", "dilutedEps", "dilutedSharesOutstanding"]
    : [
        "revenue",
        "costOfRevenue",
        "grossProfit",
        "ebit",
        "interestExpense",
        "incomeBeforeTax",
        "incomeTax",
        "netIncome",
        "dilutedEps",
        "dilutedSharesOutstanding",
      ];
  const reqBsFields: Array<keyof BalanceSheetRecord> = isBank
    ? ["cashAndCashEquivalents", "totalAssets", "deposits", "totalDebt", "totalLiabilities", "shareholdersEquity"]
    : [
        "cashAndCashEquivalents",
        "accountsReceivable",
        "inventory",
        "currentAssets",
        "totalAssets",
        "accountsPayable",
        "currentLiabilities",
        "totalDebt",
        "totalLiabilities",
        "shareholdersEquity",
      ];
  const reqCfFields: Array<keyof CashFlowRecord> = isBank
    ? ["operatingCashFlow", "investingCashFlow", "financingCashFlow"]
    : ["operatingCashFlow", "capitalExpenditure", "freeCashFlow", "investingCashFlow", "financingCashFlow"];

  const missingCritical: string[] = [];
  let expectedCritical = 0;
  let presentCritical = 0;

  for (const k of reqIncFields) {
    expectedCritical += 1;
    const v = latestInc?.[k];
    if (typeof v === "number" && Number.isFinite(v)) presentCritical += 1;
    else missingCritical.push(`IS.${String(k)}`);
  }
  for (const k of reqBsFields) {
    expectedCritical += 1;
    const v = latestBs?.[k];
    if (typeof v === "number" && Number.isFinite(v)) presentCritical += 1;
    else missingCritical.push(`BS.${String(k)}`);
  }
  for (const k of reqCfFields) {
    expectedCritical += 1;
    const v = latestCf?.[k];
    if (typeof v === "number" && Number.isFinite(v)) presentCritical += 1;
    else missingCritical.push(`CF.${String(k)}`);
  }

  const dataCoveragePct =
    hasAnyStmt && expectedCritical > 0
      ? Number(((presentCritical / expectedCritical) * 100).toFixed(1))
      : 0;
  const completenessDetails = [
    `${presentCritical}/${expectedCritical} required institutional metrics populated for ${isBank ? "financial institution" : "corporate"} model (${dataCoveragePct}%).`,
  ];
  if (missingCritical.length > 0) {
    completenessDetails.push(`Missing fields (preserved as null): ${missingCritical.slice(0, 8).join(", ")}${missingCritical.length > 8 ? ` (+${missingCritical.length - 8} more)` : ""}.`);
  }

  // 5. Period consistency (10%)
  let periodScore = hasAnyStmt ? 100 : 0;
  const periodDetails: string[] = [];
  if (hasAnyStmt) {
    const mixedErr = validation.issues.filter((i) => i.id.startsWith("mixed-period-")).length;
    const dupCount = validation.issues.filter((i) => i.id.startsWith("dup-")).length;
    const overlapCount = validation.issues.filter((i) => i.id.startsWith("overlap-")).length;
    const orderCount = validation.issues.filter((i) => i.id.startsWith("order-")).length;
    periodScore -= mixedErr * 60 + dupCount * 20 + overlapCount * 15 + orderCount * 15;
    if (incomeStatements.length > 0 && incomeStatements.length < 3 && incomeStatements[0]?.periodType !== "ttm") {
      periodScore -= 15;
      periodDetails.push(`Short history depth (${incomeStatements.length} period(s) available).`);
    }
    if (mixedErr + dupCount + overlapCount + orderCount === 0 && periodScore >= 85) {
      periodDetails.push("Sequential reporting periods with zero duplicate or mixed annual/quarterly frames.");
    } else if (mixedErr > 0 || overlapCount > 0 || dupCount > 0) {
      periodDetails.push(
        `Detected ${mixedErr} mixed-period errors, ${dupCount} duplicates, ${overlapCount} overlapping periods, ${orderCount} ordering issues.`
      );
    }
    periodScore = clampScore(periodScore);
  } else {
    periodDetails.push("No periods available to audit.");
  }

  // 6. Currency & unit integrity (10%)
  let currencyScore = hasAnyStmt ? 100 : 0;
  const curDetails: string[] = [];
  if (hasAnyStmt) {
    const currErr = validation.issues.filter((i) => i.id.startsWith("curr-")).length;
    const quoteCurrMismatch = validation.issues.filter((i) => i.id.startsWith("quote-stmt-currency-")).length;
    const scaleJumps = validation.issues.filter((i) => i.id.startsWith("scale-jump-")).length;
    const missingUnits = [latestInc, latestBs, latestCf].filter(
      (r) => r && (!r.currency || !r.reportedUnit)
    ).length;
    currencyScore -= currErr * 60 + quoteCurrMismatch * 25 + scaleJumps * 25 + missingUnits * 15;
    currencyScore = clampScore(currencyScore);
    if (currErr === 0 && scaleJumps === 0 && quoteCurrMismatch === 0) {
      curDetails.push(
        `Consistent ${latestInc?.currency || latestBs?.currency || "native"} reporting (${latestInc?.reportedUnit || "base units"}).`
      );
    } else {
      curDetails.push(
        `Currency/scale anomalies flagged: ${currErr} currency conflicts, ${quoteCurrMismatch} quote mismatches, ${scaleJumps} scale jumps.`
      );
    }
  } else {
    curDetails.push("Currency and unit verification unavailable.");
  }

  // 7. Accounting reconciliation (10%)
  let reconScore = hasAnyStmt ? 100 : 0;
  const reconDetails: string[] = [];
  if (hasAnyStmt) {
    const bsUnbalErr = validation.issues.filter(
      (i) => i.id.startsWith("bs-unbalanced-") && i.severity === "error"
    ).length;
    const bsUnbalWarn = validation.issues.filter(
      (i) => i.id.startsWith("bs-unbalanced-") && i.severity === "warning"
    ).length;
    const nonPosAssets = validation.issues.filter((i) => i.id.startsWith("bs-nonpos-assets-")).length;
    const cfRollWarn = validation.issues.filter((i) => i.id.startsWith("cf-cash-roll-")).length;
    if (balanceSheets.length === 0) {
      reconScore -= 35;
      reconDetails.push("Balance sheet absent; Assets = Liabilities + Equity identity cannot be verified.");
    }
    reconScore -= bsUnbalErr * 50 + nonPosAssets * 50 + bsUnbalWarn * 20 + cfRollWarn * 15;
    reconScore = clampScore(reconScore);
    if (bsUnbalErr + bsUnbalWarn + nonPosAssets + cfRollWarn === 0 && balanceSheets.length > 0) {
      reconDetails.push("Assets = Liabilities + Equity and cash roll-forward checks passed within tolerance.");
    } else if (balanceSheets.length > 0) {
      reconDetails.push(
        `Reconciliation alerts: ${bsUnbalErr} BS errors, ${bsUnbalWarn} BS warnings, ${cfRollWarn} cash roll-forward warnings.`
      );
    }
  } else {
    reconDetails.push("No statements available for accounting reconciliation.");
  }

  // 8. Cross-provider agreement (10%)
  let crossScore = 0;
  const crossDetails: string[] = [];
  if (hasAnyStmt) {
    const hasSecondaryChecked =
      (statementProvider.includes("FMP") && statementProvider.includes("SEC")) ||
      sources.some((s) => s.includes("Multi-Provider")) ||
      discrepancies.length > 0;
    if (!hasSecondaryChecked) {
      crossScore = 78;
      crossDetails.push("Single verified filing source active; no secondary provider cross-check available for comparison.");
    } else if (discrepancies.length === 0) {
      crossScore = 100;
      crossDetails.push("Multi-provider revenue, earnings, assets, and operating cash flow aligned within tolerance.");
    } else {
      const unresolvedCount = discrepancies.filter((d) => d.severity !== "info").length;
      const explainedCount = discrepancies.filter((d) => d.severity === "info").length;
      if (unresolvedCount === 0) {
        crossScore = clampScore(Math.max(88, 100 - explainedCount * 2));
        crossDetails.push(
          `${explainedCount} presentation/definition difference(s) documented transparently (underlying core filings align).`
        );
      } else {
        crossScore = clampScore(Math.max(25, 100 - unresolvedCount * 12 - explainedCount * 2));
        crossDetails.push(
          `${unresolvedCount} cross-provider discrepancy warning(s)${
            explainedCount > 0 ? ` and ${explainedCount} explained definition notice(s)` : ""
          } surfaced explicitly without altering reported figures.`
        );
      }
    }
  } else {
    crossDetails.push("Cross-provider verification unavailable.");
  }

  const dimensions: DataQualityDimension[] = [
    {
      id: "provider_reliability",
      label: "Provider Pedigree",
      score: providerScore,
      weight: 0.15,
      status: scoreToStatus(providerScore, hasAnyStmt),
      summary: `${statementProvider}`,
      details: provDetails,
    },
    {
      id: "freshness",
      label: "Data Freshness",
      score: freshnessScore,
      weight: 0.1,
      status: scoreToStatus(freshnessScore, hasAnyStmt),
      summary: freshness.latestReportDate
        ? `Latest filing period ${freshness.latestReportDate}`
        : "No filing date",
      details: freshDetails,
    },
    {
      id: "provenance_completeness",
      label: "Field Provenance",
      score: provCompletenessScore,
      weight: 0.15,
      status: scoreToStatus(provCompletenessScore, hasAnyStmt),
      summary: `${provStats.provenanceCoveragePct}% fields attributed`,
      details: provCompDetails,
    },
    {
      id: "statement_completeness",
      label: "Metric Coverage",
      score: clampScore(dataCoveragePct),
      weight: 0.2,
      status: scoreToStatus(dataCoveragePct, hasAnyStmt),
      summary: `${presentCritical}/${expectedCritical} key metrics (${dataCoveragePct}%)`,
      details: completenessDetails,
    },
    {
      id: "period_consistency",
      label: "Period Integrity",
      score: periodScore,
      weight: 0.1,
      status: scoreToStatus(periodScore, hasAnyStmt),
      summary: periodScore >= 85 ? "Consistent periods" : "Period warnings/errors",
      details: periodDetails,
    },
    {
      id: "currency_unit_consistency",
      label: "Currency & Units",
      score: currencyScore,
      weight: 0.1,
      status: scoreToStatus(currencyScore, hasAnyStmt),
      summary: latestInc?.reportedUnit || latestBs?.reportedUnit || "—",
      details: curDetails,
    },
    {
      id: "accounting_reconciliation",
      label: "Accounting Balance",
      score: reconScore,
      weight: 0.1,
      status: scoreToStatus(reconScore, hasAnyStmt),
      summary: reconScore >= 85 ? "Reconciled" : "Reconciliation notices",
      details: reconDetails,
    },
    {
      id: "cross_provider_agreement",
      label: "Cross-Source Audit",
      score: crossScore,
      weight: 0.1,
      status: scoreToStatus(crossScore, hasAnyStmt),
      summary:
        discrepancies.length > 0
          ? `${discrepancies.length} discrepancy alert(s)`
          : crossScore === 100
            ? "Sources aligned"
            : "Single-source only",
      details: crossDetails,
    },
  ];

  let overallScore = hasAnyStmt
    ? clampScore(dimensions.reduce((acc, d) => acc + d.score * d.weight, 0))
    : 0;

  if (hasAnyStmt && balanceSheets.length === 0) {
    overallScore = Math.min(overallScore, 68);
  }
  if (hasAnyStmt && cashFlows.length === 0) {
    overallScore = Math.min(overallScore, 80);
  }
  if (errors.length > 0) {
    overallScore = Math.min(overallScore, 54);
  }

  const grade = gradeFromScore(overallScore);
  const explanation = !hasAnyStmt
    ? "Score 0 (F): no verified financial statements returned by configured providers."
    : `Composite score ${overallScore}/100 (${grade}) weighted across provider pedigree (15%), freshness (10%), field provenance (15%), critical metric coverage ${dataCoveragePct}% (20%), period integrity (10%), currency/units (10%), accounting reconciliation (10%), and cross-source audit (10%).`;

  return {
    overallScore,
    grade,
    dataCoveragePct,
    provenanceCoveragePct: provStats.provenanceCoveragePct,
    dimensions,
    warnings: Array.from(new Set(warnings)),
    errors: Array.from(new Set(errors)),
    sources,
    evaluatedAt,
    freshness,
    explanation,
  };
}

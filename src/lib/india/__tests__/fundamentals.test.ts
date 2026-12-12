import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseScreenerDmaPayload,
  parseScreenerFundamentalsHtml,
} from "@/lib/india/fundamentals";

const SAMPLE_SCREENER_HTML = `
<div data-company-id="1298">
  <ul id="top-ratios">
    <li><span class="name">Market Cap</span> <span class="nowrap value">₹ 13,39,219 Cr.</span></li>
    <li><span class="name">Current Price</span> <span class="nowrap value">₹ 868</span></li>
    <li><span class="name">High / Low</span> <span class="nowrap value">₹ 1,006 / 669</span></li>
    <li><span class="name">Stock P/E</span> <span class="nowrap value">16.7</span></li>
    <li><span class="name">Book Value</span> <span class="nowrap value">₹ 391</span></li>
    <li><span class="name">Dividend Yield</span> <span class="nowrap value">1.50 %</span></li>
    <li><span class="name">ROCE</span> <span class="nowrap value">7.02 %</span></li>
    <li><span class="name">ROE</span> <span class="nowrap value">13.6 %</span></li>
  </ul>
  <section id="balance-sheet">
    <table>
      <tbody>
        <tr><td>Equity Capital</td><td>554</td><td>765</td></tr>
        <tr><td>Reserves</td><td>2,80,000</td><td>4,55,000</td></tr>
        <tr><td>Borrowings</td><td>1,20,000</td><td>2,27,882</td></tr>
      </tbody>
    </table>
  </section>
</div>
`;

describe("India Screener Fundamentals & DMA Parser", () => {
  it("parses Market Cap, P/E, Book Value, ROCE, ROE, Dividend Yield, 52W range, D/E, and companyId cleanly", () => {
    const parsed = parseScreenerFundamentalsHtml(SAMPLE_SCREENER_HTML, "HDFCBANK.NS");
    assert.ok(parsed);
    assert.equal(parsed.symbol, "HDFCBANK.NS");
    assert.equal(parsed.companyId, "1298");
    assert.equal(parsed.marketCapCr, 1339219);
    assert.equal(parsed.pe, 16.7);
    assert.equal(parsed.bookValue, 391);
    assert.equal(parsed.divYieldPct, 1.5);
    assert.equal(parsed.rocePct, 7);
    assert.equal(parsed.roePct, 13.6);
    assert.equal(parsed.week52High, 1006);
    assert.equal(parsed.week52Low, 669);
    assert.equal(parsed.debtToEquity, 0.5);
  });

  it("returns null when top-ratios is missing or all key ratios are absent", () => {
    assert.equal(parseScreenerFundamentalsHtml("<html><body>Empty</body></html>", "TEST.NS"), null);
    assert.equal(
      parseScreenerFundamentalsHtml('<ul id="top-ratios"><li>Face Value ₹ 10.0</li></ul>', "TEST.NS"),
      null
    );
  });

  it("parses latest DMA50 and DMA200 values and ignores malformed entries", () => {
    const dma = parseScreenerDmaPayload({
      datasets: [
        { metric: "DMA50", values: [["2026-12-10", "790.2"], ["2026-12-11", 797.91]] },
        { metric: "DMA200", values: [["2026-12-11", "794.55"]] },
        { metric: "Volume", values: [["2026-12-11", 10000]] },
      ],
    });
    assert.equal(dma.fiftyDayAvg, 797.91);
    assert.equal(dma.twoHundredDayAvg, 794.55);

    const emptyDma = parseScreenerDmaPayload(null);
    assert.equal(emptyDma.fiftyDayAvg, null);
    assert.equal(emptyDma.twoHundredDayAvg, null);
  });
});

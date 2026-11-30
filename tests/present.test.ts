import assert from "node:assert/strict";
import test from "node:test";

import { formatChart, formatTable, seriesFromRows } from "../src/present/format.js";

test("formatTable builds markdown and csv", () => {
  const result = formatTable(
    [
      { name: "Cash", closingBalance: -1200 },
      { name: "Sales", closingBalance: 5000 },
    ],
    [
      { key: "name", label: "Ledger" },
      { key: "closingBalance", label: "Closing" },
    ],
    "Trial Balance",
  );
  assert.match(result.markdown, /# Trial Balance/);
  assert.match(result.markdown, /\| Ledger \| Closing \|/);
  assert.match(result.markdown, /\| Cash \| -1200 \|/);
  assert.equal(result.csv.split("\n")[0], "Ledger,Closing");
  assert.equal(result.rowCount, 2);
});

test("formatChart returns mermaid bar and ascii", () => {
  const chart = formatChart(
    [
      { label: "Cash", value: -1200 },
      { label: "Sales", value: 5000 },
    ],
    { title: "Balances", chartType: "bar", unit: "INR" },
  );
  assert.match(chart.mermaid, /xychart-beta/);
  assert.match(chart.mermaid, /bar \[/);
  assert.match(chart.ascii, /Sales/);
  assert.match(chart.markdown, /```mermaid/);
});

test("formatChart pie uses absolute values", () => {
  const chart = formatChart([{ label: "Debtors", value: -900 }], { chartType: "pie", title: "AR" });
  assert.match(chart.mermaid, /pie title AR/);
  assert.match(chart.mermaid, /"Debtors" : 900/);
});

test("seriesFromRows picks name and closingBalance", () => {
  const series = seriesFromRows(
    [
      { name: "A", closingBalance: 10 },
      { name: "B", closingBalance: -40 },
      { name: "C", closingBalance: 5 },
    ],
    { limit: 2 },
  );
  assert.equal(series.length, 2);
  assert.equal(series[0]?.label, "B");
  assert.equal(series[0]?.value, -40);
});

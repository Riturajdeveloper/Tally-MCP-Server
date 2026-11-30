import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { deleteTrialBalanceConfig, listTrialBalanceConfigs, saveTrialBalanceConfig } from "../src/config/store.ts";
import { resolveTrialBalanceLayout } from "../src/config/settings.ts";
import { parseCompanies } from "../src/tally/companies.ts";
import { parseLedgers } from "../src/tally/masters.ts";
import { buildTrialBalance, parseTrialBalanceReport } from "../src/tally/trial-balance.ts";

const COMPANY_XML = `
<ENVELOPE>
  <BODY><DATA><COLLECTION>
    <COMPANY NAME="Acme &amp; Co">
      <STARTINGFROM>20250401</STARTINGFROM>
      <BOOKSFROM>1-Apr-2025</BOOKSFROM>
      <ENDINGAT>20260331</ENDINGAT>
    </COMPANY>
  </COLLECTION></DATA></BODY>
</ENVELOPE>`;

const LEDGER_XML = `
<ENVELOPE><BODY><DATA><COLLECTION>
  <LEDGER NAME="Cash">
    <PARENT>Cash-in-Hand</PARENT>
    <OPENINGBALANCE TYPE="Amount">-500.00</OPENINGBALANCE>
    <CLOSINGBALANCE>-800.00</CLOSINGBALANCE>
    <ISBILLWISEON>No</ISBILLWISEON>
  </LEDGER>
  <LEDGER NAME="Sales">
    <PARENT>Sales Accounts</PARENT>
    <OPENINGBALANCE></OPENINGBALANCE>
    <CLOSINGBALANCE>1200 Cr</CLOSINGBALANCE>
    <ISBILLWISEON>Yes</ISBILLWISEON>
  </LEDGER>
</COLLECTION></DATA></BODY></ENVELOPE>`;

const TRIAL_XML = `
<ENVELOPE>
  <DSPACCNAME><DSPDISPNAME>Current Assets</DSPDISPNAME></DSPACCNAME>
  <DSPACCINFO>
    <DSPOPAMTA>-500.00</DSPOPAMTA>
    <DSPDRAMTA>300.00</DSPDRAMTA>
    <DSPCRAMTA></DSPCRAMTA>
    <DSPCLAMTA>-800.00</DSPCLAMTA>
  </DSPACCINFO>
  <DSPACCNAME><DSPDISPNAME>Cash</DSPDISPNAME></DSPACCNAME>
  <DSPACCINFO>
    <DSPOPDRAMTA>500.00</DSPOPDRAMTA>
    <DSPOPCRAMTA></DSPOPCRAMTA>
    <DSPDRAMTA>300.00</DSPDRAMTA>
    <DSPCRAMTA>0.00</DSPCRAMTA>
    <DSPCLDRAMTA>800.00</DSPCLDRAMTA>
    <DSPCLCRAMTA></DSPCLCRAMTA>
  </DSPACCINFO>
  <DSPACCNAME><DSPDISPNAME>Sales</DSPDISPNAME></DSPACCNAME>
  <DSPACCINFO>
    <DSPOPAMTA>0</DSPOPAMTA>
    <DSPDRAMTA></DSPDRAMTA>
    <DSPCRAMTA>1,200.00</DSPCRAMTA>
    <DSPCLAMTA>1200</DSPCLAMTA>
  </DSPACCINFO>
</ENVELOPE>`;

test("company and ledger XML keep names, groups, and signed balances", () => {
  const [company] = parseCompanies(COMPANY_XML);
  assert.ok(company);
  assert.equal(company.name, "Acme & Co");
  assert.equal(company.booksFrom, "2025-04-01");

  const ledgers = parseLedgers(LEDGER_XML);
  assert.deepEqual(
    ledgers.map((ledger) => [ledger.name, ledger.parent, ledger.openingBalance, ledger.closingBalance, ledger.billWise]),
    [
      ["Cash", "Cash-in-Hand", -500, -800, false],
      ["Sales", "Sales Accounts", 0, 1200, true],
    ],
  );
});

test("trial balance keeps ledgers, drops group headings, and walks subgroups", () => {
  const reportRows = parseTrialBalanceReport(TRIAL_XML);
  assert.equal(reportRows.length, 3);
  const cash = reportRows.find((row) => row.name === "Cash");
  assert.ok(cash);
  assert.equal(cash.openingBalance, -500);
  assert.equal(cash.debit, 300);
  assert.equal(cash.closingBalance, -800);

  const result = buildTrialBalance({
    reportRows,
    ledgers: [
      { name: "Cash", parent: "Cash-in-Hand", openingBalance: -500, closingBalance: -800, billWise: false },
      { name: "Sales", parent: "Sales Accounts", openingBalance: 0, closingBalance: 1200, billWise: true },
      { name: "Rent", parent: "Indirect Expenses", openingBalance: 0, closingBalance: 0, billWise: false },
    ],
    groups: [
      { name: "Cash-in-Hand", parent: "Current Assets" },
      { name: "Current Assets", parent: "Primary" },
      { name: "Sales Accounts", parent: "Primary" },
    ],
    layout: {
      columns: ["name", "parent", "closing_balance", "closing_side"],
      hideZero: true,
      group: "Current Assets",
    },
    fromDate: "2025-04-01",
    toDate: "2026-03-31",
  });

  assert.equal(result.rowCount, 1);
  assert.deepEqual(result.rows[0], {
    name: "Cash",
    parent: "Cash-in-Hand",
    closing_balance: -800,
    closing_side: "Dr",
  });
  assert.match(result.warning ?? "", /group heading/);
});

test("a prompt column list replaces a saved layout, and a blank group clears it", () => {
  const resolved = resolveTrialBalanceLayout(
    { columns: ["name", "closing_balance"], hideZero: true, group: "Sundry Debtors" },
    { columns: ["name", "debit", "credit"], group: "  " },
  );
  assert.deepEqual(resolved.columns, ["name", "debit", "credit"]);
  assert.equal(resolved.hideZero, true);
  assert.equal(resolved.group, undefined);
});

test("saved layouts round-trip on disk and can be deleted", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tallyprime-mcp-"));
  const previous = process.env.TALLY_MCP_CONFIG_DIR;
  process.env.TALLY_MCP_CONFIG_DIR = directory;
  try {
    await saveTrialBalanceConfig({
      name: "compact",
      columns: ["closing_balance"],
      hideZero: true,
      group: "Bank Accounts",
      updatedAt: "2026-11-28T00:00:00.000Z",
    });
    const [saved] = await listTrialBalanceConfigs();
    assert.ok(saved);
    assert.deepEqual(saved.columns, ["name", "closing_balance"]);
    assert.equal(saved.group, "Bank Accounts");
    assert.equal(await deleteTrialBalanceConfig("compact"), true);
    assert.deepEqual(await listTrialBalanceConfigs(), []);
  } finally {
    if (previous === undefined) delete process.env.TALLY_MCP_CONFIG_DIR;
    else process.env.TALLY_MCP_CONFIG_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

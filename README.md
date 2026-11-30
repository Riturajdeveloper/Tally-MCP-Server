# Tallyprime-mcp

**tallyprime-mcp** is a local [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server that connects an AI assistant (for example Claude Desktop) to **TallyPrime** on your Windows PC.

It talks to Tally over the **XML port** (usually `9000`). The assistant can then read company data, create or change masters and vouchers, and format results as tables or charts — without you clicking through every Tally screen by hand.

| | |
| --- | --- |
| Version | `0.5.0` |
| Runtime | Node.js 20+ |
| Tally side | TallyPrime with a company open and XML Server enabled |
| Transport | MCP over stdio → HTTP XML to Tally |

---

## What this project is (and is not)

**It is**

- A bridge between Claude (or any MCP client) and a running TallyPrime instance
- A tool pack for day-to-day accounting: ledgers, stock, vouchers, reports
- Safe-by-default for writes: mutating tools preview first unless `confirm: true`

**It is not**

- A replacement for TallyPrime itself
- A cloud SaaS or remote Tally hosting product
- A way to open companies that are only on disk (the company must already be loaded in Tally)
- A guarantee that every F12 option or inactive voucher type is supported

---

## How it works

```text
You  →  Claude Desktop (MCP client)
              ↓  stdio
       tallyprime-mcp (this repo → dist/index.js)
              ↓  HTTP XML (UTF-16) on port 9000
       TallyPrime (company open, acting as Server)
```

1. You ask Claude in natural language (“Show Abc Party’s GSTIN”, “Create a Sales invoice…”).
2. Claude picks an MCP **tool** and fills its arguments.
3. This server builds Tally XML, sends it to `localhost:9000`, parses the reply, and returns structured JSON.
4. Claude explains the result (and can turn it into a Markdown table or chart).

**Amount convention used everywhere:** signed Tally amounts where **negative = debit** and **positive = credit**. Period debit/credit columns (when present) are positive totals.

---

## Before you start

1. Install **Node.js 20+**.
2. In TallyPrime: **F1 → Settings → Connectivity** → set TallyPrime to act as **Server** (or Client/Server) on port **9000**.
3. Open the company you want the assistant to use (example: *Bhrama Enterprises*).
4. Prefer a licensed company; educational mode can truncate dates and reports.
5. Back up the company before bulk create / alter / delete.

---

## Install, build, run

```powershell
cd E:\tallyprime-mcp
npm install
npm test
npm run build
npm start
```

`npm start` runs the MCP server on stdio. Claude Desktop starts it for you when configured as below.

### Claude Desktop configuration

Edit the Claude Desktop MCP config (Store build path example):

`C:\Users\ritur\AppData\Local\Claude-Data\claude_pzs8sxrjxfjjc\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "TallyPrime": {
      "command": "node",
      "args": ["E:\\tallyprime-mcp\\dist\\index.js"],
      "env": {
        "TALLY_HOST": "localhost",
        "TALLY_PORT": "9000"
      }
    }
  }
}
```

After every rebuild, **fully quit Claude from the system tray** and reopen it. In the MCP log you should see:

```text
tallyprime-mcp 0.5.0 listening on stdio
```

---

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `TALLY_HOST` | `localhost` | Host where Tally listens (resolved to `127.0.0.1`) |
| `TALLY_PORT` | `9000` | Tally XML port |
| `TALLY_TIMEOUT_MS` | `60000` | Per-request timeout |
| `TALLY_RETRIES` | `3` | Retries when Tally resets the socket |
| `TALLY_REQUEST_GAP_MS` | `250` | Pause between Tally calls (reduces connection drops) |
| `BLOCK_WRITE` | unset | Set to `1` to block every create/update/delete |
| `TALLY_MCP_CONFIG_DIR` | app config dir | Folder for saved Trial Balance layouts |

---

## Safety rules for writes

Every tool that changes Tally data accepts an optional **`confirm`** flag:

- `confirm` omitted or `false` → **preview only** (nothing is sent to Tally as a mutation)
- `confirm: true` → apply the change
- `BLOCK_WRITE=1` → all mutations are refused even with `confirm: true`

Companies **cannot** be deleted through this server. Tally itself still refuses to delete masters used in vouchers or as parents, and may block alters when audit / edit-log locks apply.

---

## Complete tool reference (54 tools)

Tools are grouped by job. Names are the exact MCP tool names Claude calls.

**Reference-list coverage (v0.5.0):** outstanding summaries/ageing/unadjusted, stock group/item/movement/profitability/vouchers, ledger group balance & ledger vouchers, financial statements, ratio analysis, cash/fund flow, statistics, smart find, company details, and exported-file helper — in addition to the original read/write/present tools.

### 1. Company and masters (read)

#### `list_companies`
Lists companies **currently loaded** in the running TallyPrime instance (name, books-from, period end). Company files that exist only on disk are not listed. Use this first to confirm which company Claude will talk to.

#### `list_ledgers`
Lists ledgers with a **short summary**: name, parent group, bill-wise flag, opening and closing balances for the period open in Tally. Supports `nameContains` and `limit`. For address / GST / phone / email, use **`get_ledger`** instead.

#### `get_ledger`
Reads **one ledger in full**: aliases, parent, balances, bill-wise, mailing name, address lines, country, state, PIN, phone, mobile, fax, contact person, email, credit period, income-tax number, and GST block (registration type, GSTIN, place of supply). Use when the user asks for party details.

#### `list_masters`
Lists master names for one collection. Supported collections:

`group`, `vouchertype`, `unit`, `godown`, `stockgroup`, `stockitem`, `costcategory`, `costcentre`, `currency`, `attendancetype`

Useful to confirm exact names before creating vouchers or stock items.

#### `list_vouchers`
Lists vouchers in a date range (optional filters: voucher type, voucher number). Returns date, type, number, narration, and identifiers used later for alter/delete. Prefer this before `delete_vouchers` or `update_vouchers` if the voucher number is uncertain.

---

### 2. Company details and smart find

#### `get_company_details`
Richer open-company details (period, mailing name, state/country/PIN, phone, email, GSTIN when exported).

#### `smart_find`
Search masters by text across ledgers, groups, stock items, voucher types, godowns and units.

### 3. Financial and stock reports (read)

Report dates past the company period end are **clamped** automatically (Tally drops the XML connection otherwise). Signed balances follow the debit/credit convention above.

#### `get_trial_balance`
Ledger-wise Trial Balance for a date range. Group headings are omitted so rows can be summed. Optional saved layout via `configName`, or one-off `columns` / `hideZero` / `group`. Default columns: name, parent, opening, debit, credit, closing.

#### `get_balance_sheet`
Exports Tally’s Balance Sheet for a date range and returns named rows with closing amounts.

#### `get_profit_loss`
Exports Tally’s Profit and Loss report for a date range.

#### `financial_statements_report`
Combined Balance Sheet + Profit & Loss pack.

#### `ratio_analysis_report`
Tally Ratio Analysis (liquidity, turnover, profitability ratios, etc.).

#### `cash_fund_flow_report`
Monthly Cash Flow or Funds Flow.

#### `cash_fund_flow_summary_report`
Cash Flow Projection summary.

#### `statistics_report`
Voucher counts by type (direct / cancelled).

#### `get_stock_summary` / `list_stockitem_balance`
Stock summary / item-wise closing quantity, rate, and value.

#### `list_stock_group_balance` / `summarise_stock_balance`
Stock group summary and quick totals (item or godown scope).

#### `list_stock_ledgerwise_movement` / `list_ledger_stockwise_movement`
Movement Analysis (in/out qty and value).

#### `list_stock_profitability` / `list_ledger_profitability`
Gross margin style view derived from movement in/out values.

#### `list_stock_vouchers`
Voucher-wise inward/outward register for one stock item.

#### `get_bills_outstanding`
Bill-wise **receivable** or **payable** outstanding as on a date (`nature`: `receivable` | `payable`).

#### `summarise_outstanding_company` / `summarise_outstanding_by_party`
Company totals or party/group break-up of outstanding.

#### `summarise_bill_info` / `list_bill_transactions`
One bill’s summary and the voucher/item lines behind bills.

#### `summarise_outstanding_ageing`
Age buckets (0–30 … 180+ days) from Tally overdue days.

#### `summarise_unadjusted_outstanding` / `list_unadjusted_outstanding`
On-account / blank-reference style outstanding.

#### `get_ledger_balance` / `summarise_ledger_balance`
Single-ledger closing balance, or a summary of non-zero ledger balances.

#### `list_ledger_group_balance`
Group Summary closing balances.

#### `list_ledger_vouchers`
Ledger Vouchers register for one ledger.

#### `summarise_transaction_vouchers`
Statistics + voucher-type counts for a period.

#### `ask_exported_file`
Read a local exported XML/CSV/TXT/JSON file and return a structural summary + excerpt for Q&A.

---

### 4. Trial Balance layout helpers (local files only)

These tools change **files on this computer**, not Tally masters.

#### `list_report_configs`
Lists available Trial Balance column ids and any layouts saved locally.

#### `save_report_config`
Saves a named layout (columns, optional hide-zero, optional group filter) for later `get_trial_balance` calls via `configName`.

#### `delete_report_config`
Deletes a saved layout by name. Does not delete anything inside Tally.

---

### 5. Presentation (tables and charts)

These tools do **not** call Tally. Claude should call them **after** a report/list tool when the user wants a table or graph.

#### `present_table`
Turns row objects into a **Markdown table** plus **CSV** (for Excel copy-paste).

#### `present_chart`
Turns labeled numbers into a **Mermaid** bar / pie / line chart plus an **ASCII** bar fallback for clients that do not render Mermaid.

#### `present_data`
One-shot helper: from report rows, build table and/or chart (`format`: `table` | `chart` | `both`). Picks sensible label/value fields (`name`, `closingBalance`, `amount`, …) unless you override them.

Example ask: *“Show Trial Balance as a table and a bar chart of the top closing balances.”*

---

### 6. Masters (write)

All of these require `confirm: true` to apply.

#### `create_ledgers`
Creates ledgers under an existing parent group. Optional opening balance, bill-wise, mailing, and GST fields.

#### `update_ledgers`
Alters existing ledgers (rename via `currentName`, parent, opening balance, bill-wise, mailing, GST).

#### `create_groups`
Creates account groups. `parent` is required (`Primary` for a top-level group).

#### `update_groups`
Renames or re-parents groups (`currentName` when renaming).

#### `create_stock_items`
Creates stock items under a stock group (optional base units and opening qty/value/rate).

#### `update_stock_items`
Updates / renames stock items.

#### `delete_masters`
Deletes masters when Tally allows it. Collections: `group`, `ledger`, `vouchertype`, `unit`, `godown`, `stockgroup`, `stockitem`, `costcategory`, `costcentre`, `currency`, `attendancetype`. Unused masters only; companies cannot be deleted here.

---

### 7. Vouchers (write)

#### `create_vouchers`
Creates one or more vouchers. Behaviour depends on `voucherType`:

| Kind | Active examples | What to pass |
| --- | --- | --- |
| Accounting | Journal, Payment, Receipt, Contra, Payroll | `accountingEntry` (≥ 2 lines, must balance) |
| Invoice | Sales, Purchase, item-wise Credit/Debit Note | `partyLedgerName` + `inventoryEntries` (+ optional `gst`) |
| Order | Sales Order, Purchase Order | `partyLedgerName` + `inventoryEntries` |
| Inventory note | Delivery Note, Receipt Note, Rejections In | `partyLedgerName` + `inventoryEntries` |
| Stock journal | Stock Journal | `stockTransfers` (`fromGodown` → `toGodown`) |
| Physical stock | Physical Stock | `inventoryEntries` |

- Ledger lines: **negative = debit**, **positive = credit**
- Item invoices: stock item, qty, rate, Sales/Purchase ledger; optional `gst` (`cgst_sgst` or `igst`) auto-builds tax + party totals
- Bank lines may include `bankAllocations` (cheque, UPI, …)
- Payroll may include optional `costCentreAllocations`
- `isOptional: true` creates a draft that does not affect books until made regular in Tally

#### `update_vouchers`
Overwrites an existing voucher (`date` + `voucherType` + `voucherNumber` required). Looks the voucher up first. Same payload shapes as create.

#### `delete_vouchers`
Deletes vouchers by date, type, and voucher number (after lookup). Call `list_vouchers` first if the number is unclear. Set `confirm: true` to apply.

---

## Typical prompts for Claude

**Read**

> List open companies, then show full details for ledger Abc Party including GSTIN and address.

> Get Trial Balance for FY 2025-26 and present it as a table and a bar chart of the largest closing balances.

**Write (always ask for preview first)**

> Create a Sales voucher dated 2025-11-29 for Abc Party: 2 nos of Hp Pavilion 14 Laptop at ₹45000, Sales ledger, CGST+SGST 18%. Preview first, then ask me before confirm.

> Create a Sales Order for Abc Party for 1 Coffee Powder at ₹100. Preview only.

> Transfer 1 Coffee Powder from Main Location to Warehouse 01 with a Stock Journal. Preview first.

---

## Smoke test

With Tally open and the company loaded:

```powershell
npm run build
node scripts/smoke-tools.mjs
```

This exercises all registered tools (writes stay in preview unless you pass `--live-write`). Expect a `SUMMARY …/… passed` line.

---

## Limits of “full access”

Tally’s XML interface covers most day-to-day work, but not everything in the UI:

- Some company features and F12 options are UI-only
- Educational mode can return incomplete periods
- Audit / edit-log locks can block alter or delete
- Inactive voucher types (Memorandum, Job Work, Attendance, …) are not targeted
- Payroll support is ledger-based (optional cost centre); full employee payroll screens are not fully modeled
- Always back up before bulk overwrite or delete

---

## Project layout (for developers)

| Path | Role |
| --- | --- |
| `src/index.ts` | MCP process entry (stdio) |
| `src/server.ts` | Registers read + layout tools |
| `src/tools/report-tools.ts` | BS, P&L, stock, bills, ledger balance |
| `src/tools/present-tools.ts` | Tables and charts |
| `src/tools/write-tools.ts` | Masters and vouchers |
| `src/tally/` | XML client, parsers, import builders |
| `dist/` | Compiled JS that Claude actually runs |
| `scripts/smoke-tools.mjs` | End-to-end tool smoke test |

```powershell
npm test    # unit tests
npm run build
```

import fs from "node:fs/promises";
import path from "node:path";

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import {
  filterUnadjustedBills,
  getCashOrFundFlow,
  getFinancialStatements,
  getGodownSummary,
  getGroupOutstandings,
  getLedgerGroupBalance,
  getLedgerVoucherRegister,
  getRatioAnalysis,
  getStatisticsReport,
  getStockGroupBalance,
  getStockMovement,
  getStockProfitability,
  getStockVouchers,
  loadOutstandingBills,
  smartFind,
  summariseLedgerBalance,
  summariseOutstanding,
  summariseOutstandingAgeing,
  summariseTransactionVouchers,
} from "../tally/analytics.js";
import { getCompanyDetails } from "../tally/companies.js";
import { assertDateRange } from "../tally/values.js";

const companyField = z
  .string()
  .trim()
  .max(256)
  .optional()
  .describe("Company name loaded in Tally. Omit to use the active company.");

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");

type RunFn = (work: () => Promise<unknown>) => Promise<{ content: { type: "text"; text: string }[]; isError?: true }>;

export function registerAnalyticsTools(server: McpServer, run: RunFn): void {
  // —— Company / find ————————————————————————————————————————————————
  server.registerTool(
    "get_company_details",
    {
      title: "List company details",
      description:
        "Read details for an open Tally company: name, books period, mailing name, state, country, PIN, phone, email and GSTIN when Tally exports them.",
      inputSchema: z.object({
        company: companyField,
      }),
    },
    async ({ company }) => run(async () => ({ company: await getCompanyDetails(company) })),
  );

  server.registerTool(
    "smart_find",
    {
      title: "Smart find",
      description:
        "Search open-company masters by text across ledgers, groups, stock items, voucher types, godowns and units. Use when the user is unsure of an exact name.",
      inputSchema: z.object({
        company: companyField,
        text: z.string().trim().min(1).max(200),
        limit: z.number().int().min(1).max(200).optional(),
      }),
    },
    async ({ company, text, limit }) => run(async () => smartFind({ company, text, limit })),
  );

  // —— Outstanding ————————————————————————————————————————————————
  server.registerTool(
    "summarise_outstanding_company",
    {
      title: "Summarise outstanding for company",
      description: "Company-level receivable or payable outstanding totals, party count and bill count as on a date.",
      inputSchema: z.object({
        company: companyField,
        toDate: isoDate,
        nature: z.enum(["receivable", "payable"]).default("receivable"),
      }),
    },
    async ({ company, toDate, nature }) =>
      run(async () => {
        const loaded = await loadOutstandingBills({ company, toDate, nature });
        return {
          company: loaded.company,
          toDate: loaded.toDate,
          nature,
          ...(loaded.warning ? { warning: loaded.warning } : {}),
          summary: summariseOutstanding(loaded.bills),
        };
      }),
  );

  server.registerTool(
    "summarise_outstanding_by_party",
    {
      title: "Summarise outstanding by party or group",
      description:
        "Outstanding break-up by party (from bills) or by group (Group Outstandings report). Use mode party or group.",
      inputSchema: z.object({
        company: companyField,
        toDate: isoDate,
        nature: z.enum(["receivable", "payable"]).default("receivable"),
        mode: z.enum(["party", "group"]).default("party"),
        limit: z.number().int().min(1).max(500).optional(),
      }),
    },
    async ({ company, toDate, nature, mode, limit }) =>
      run(async () => {
        if (mode === "group") {
          return getGroupOutstandings({ company, toDate, limit });
        }
        const loaded = await loadOutstandingBills({ company, toDate, nature });
        const summary = summariseOutstanding(loaded.bills);
        return {
          company: loaded.company,
          toDate: loaded.toDate,
          nature,
          mode: "party",
          parties: limit ? summary.byParty.slice(0, limit) : summary.byParty,
          totalAmount: summary.totalAmount,
        };
      }),
  );

  server.registerTool(
    "summarise_bill_info",
    {
      title: "Summarise bill info",
      description: "Summary for one bill reference and/or party: closing amount, overdue days and linked voucher count.",
      inputSchema: z.object({
        company: companyField,
        toDate: isoDate,
        nature: z.enum(["receivable", "payable"]).default("receivable"),
        party: z.string().trim().max(256).optional(),
        reference: z.string().trim().max(256).optional(),
      }),
    },
    async ({ company, toDate, nature, party, reference }) =>
      run(async () => {
        const loaded = await loadOutstandingBills({ company, toDate, nature });
        let bills = loaded.bills;
        if (party) bills = bills.filter((bill) => (bill.party ?? "").toLowerCase() === party.toLowerCase());
        if (reference) bills = bills.filter((bill) => (bill.reference ?? "").toLowerCase() === reference.toLowerCase());
        return {
          company: loaded.company,
          toDate: loaded.toDate,
          nature,
          count: bills.length,
          bills: bills.map((bill) => ({
            party: bill.party,
            reference: bill.reference,
            date: bill.date,
            dueDate: bill.dueDate,
            closingAmount: bill.closingAmount,
            overdueDays: bill.overdueDays,
            transactionCount: bill.transactions.length,
          })),
        };
      }),
  );

  server.registerTool(
    "list_bill_transactions",
    {
      title: "List bill transactions",
      description: "List voucher/item lines that make up outstanding bills, optionally filtered by party or bill reference.",
      inputSchema: z.object({
        company: companyField,
        toDate: isoDate,
        nature: z.enum(["receivable", "payable"]).default("receivable"),
        party: z.string().trim().max(256).optional(),
        reference: z.string().trim().max(256).optional(),
        limit: z.number().int().min(1).max(2000).optional(),
      }),
    },
    async ({ company, toDate, nature, party, reference, limit }) =>
      run(async () => {
        const loaded = await loadOutstandingBills({ company, toDate, nature });
        let bills = loaded.bills;
        if (party) bills = bills.filter((bill) => (bill.party ?? "").toLowerCase() === party.toLowerCase());
        if (reference) bills = bills.filter((bill) => (bill.reference ?? "").toLowerCase() === reference.toLowerCase());
        const rows = bills.flatMap((bill) =>
          bill.transactions.map((txn) => ({
            party: bill.party,
            billReference: bill.reference,
            ...txn,
          })),
        );
        return {
          company: loaded.company,
          toDate: loaded.toDate,
          nature,
          count: limit ? Math.min(rows.length, limit) : rows.length,
          transactions: limit ? rows.slice(0, limit) : rows,
        };
      }),
  );

  server.registerTool(
    "summarise_outstanding_ageing",
    {
      title: "Summarise outstanding ageing",
      description: "Age bills receivable or payable into 0–30, 31–60, 61–90, 91–180 and 180+ day buckets using Tally overdue days.",
      inputSchema: z.object({
        company: companyField,
        toDate: isoDate,
        nature: z.enum(["receivable", "payable"]).default("receivable"),
      }),
    },
    async ({ company, toDate, nature }) =>
      run(async () => {
        const loaded = await loadOutstandingBills({ company, toDate, nature });
        return {
          company: loaded.company,
          toDate: loaded.toDate,
          nature,
          ageing: summariseOutstandingAgeing(loaded.bills),
        };
      }),
  );

  server.registerTool(
    "summarise_unadjusted_outstanding",
    {
      title: "Summarise unadjusted outstanding",
      description:
        "Summarise bills that look unadjusted / on-account (blank or On Account style references).",
      inputSchema: z.object({
        company: companyField,
        toDate: isoDate,
        nature: z.enum(["receivable", "payable"]).default("receivable"),
      }),
    },
    async ({ company, toDate, nature }) =>
      run(async () => {
        const loaded = await loadOutstandingBills({ company, toDate, nature });
        const unadjusted = filterUnadjustedBills(loaded.bills);
        return {
          company: loaded.company,
          toDate: loaded.toDate,
          nature,
          note: "Unadjusted here means blank/On Account-style bill references. Adjusted bill-wise refs are excluded.",
          summary: summariseOutstanding(unadjusted),
        };
      }),
  );

  server.registerTool(
    "list_unadjusted_outstanding",
    {
      title: "List unadjusted outstanding details",
      description: "List unadjusted / on-account outstanding bill rows in detail.",
      inputSchema: z.object({
        company: companyField,
        toDate: isoDate,
        nature: z.enum(["receivable", "payable"]).default("receivable"),
        limit: z.number().int().min(1).max(1000).optional(),
      }),
    },
    async ({ company, toDate, nature, limit }) =>
      run(async () => {
        const loaded = await loadOutstandingBills({ company, toDate, nature });
        const unadjusted = filterUnadjustedBills(loaded.bills);
        const rows = unadjusted.map((bill) => ({
          party: bill.party,
          reference: bill.reference,
          date: bill.date,
          dueDate: bill.dueDate,
          closingAmount: bill.closingAmount,
          overdueDays: bill.overdueDays,
        }));
        return {
          company: loaded.company,
          toDate: loaded.toDate,
          nature,
          count: limit ? Math.min(rows.length, limit) : rows.length,
          bills: limit ? rows.slice(0, limit) : rows,
        };
      }),
  );

  // —— Inventory ————————————————————————————————————————————————
  server.registerTool(
    "list_stock_group_balance",
    {
      title: "List stock group/category balance",
      description: "Stock Group Summary balances (group/item hierarchy) for a date range.",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate,
        toDate: isoDate,
        limit: z.number().int().min(1).max(10000).optional(),
      }),
    },
    async ({ company, fromDate, toDate, limit }) =>
      run(async () => {
        assertDateRange(fromDate, toDate);
        return getStockGroupBalance({ company, fromDate, toDate, limit });
      }),
  );

  server.registerTool(
    "list_stockitem_balance",
    {
      title: "List stock item balance",
      description: "Item-wise stock closing qty/rate/value (Stock Summary, item-wise). Alias-style companion to get_stock_summary.",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate,
        toDate: isoDate,
        limit: z.number().int().min(1).max(10000).optional(),
      }),
    },
    async ({ company, fromDate, toDate, limit }) =>
      run(async () => {
        assertDateRange(fromDate, toDate);
        const { getBuiltInReport } = await import("../tally/reports.js");
        return getBuiltInReport("Stock Summary", { company, fromDate, toDate, limit });
      }),
  );

  server.registerTool(
    "list_stock_profitability",
    {
      title: "List stock profitability",
      description: "Stock profitability derived from Movement Analysis (in value vs out value / gross margin).",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate,
        toDate: isoDate,
        limit: z.number().int().min(1).max(10000).optional(),
      }),
    },
    async ({ company, fromDate, toDate, limit }) =>
      run(async () => {
        assertDateRange(fromDate, toDate);
        return getStockProfitability({ company, fromDate, toDate, limit });
      }),
  );

  server.registerTool(
    "list_stock_ledgerwise_movement",
    {
      title: "List stock ledgerwise movement",
      description: "Movement Analysis: inward/outward qty and value by stock item (optionally filter by name).",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate,
        toDate: isoDate,
        nameContains: z.string().trim().max(200).optional(),
        limit: z.number().int().min(1).max(10000).optional(),
      }),
    },
    async ({ company, fromDate, toDate, nameContains, limit }) =>
      run(async () => {
        assertDateRange(fromDate, toDate);
        return getStockMovement({ company, fromDate, toDate, nameContains, limit });
      }),
  );

  server.registerTool(
    "list_stock_vouchers",
    {
      title: "List stock vouchers",
      description: "Voucher-wise inward/outward register for one stock item.",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate,
        toDate: isoDate,
        stockItemName: z.string().trim().min(1).max(256),
        limit: z.number().int().min(1).max(5000).optional(),
      }),
    },
    async ({ company, fromDate, toDate, stockItemName, limit }) =>
      run(async () => {
        assertDateRange(fromDate, toDate);
        return getStockVouchers({ company, fromDate, toDate, stockItemName, limit });
      }),
  );

  server.registerTool(
    "summarise_stock_balance",
    {
      title: "Summarise stock balance",
      description: "Totals from stock summary / godown summary for a quick stock position overview.",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate,
        toDate: isoDate,
        scope: z.enum(["item", "godown"]).default("item"),
      }),
    },
    async ({ company, fromDate, toDate, scope }) =>
      run(async () => {
        assertDateRange(fromDate, toDate);
        const data =
          scope === "godown"
            ? await getGodownSummary({ company, fromDate, toDate })
            : await getStockGroupBalance({ company, fromDate, toDate });
        const total = data.rows.reduce((sum, row) => sum + (row.closingBalance ?? 0), 0);
        return {
          company: data.company,
          fromDate: data.fromDate,
          toDate: data.toDate,
          scope,
          rowCount: data.rowCount,
          totalClosingValue: Math.round(total * 100) / 100,
          rows: data.rows.slice(0, 20),
        };
      }),
  );

  // —— Ledger analytics ————————————————————————————————————————————
  server.registerTool(
    "list_ledger_group_balance",
    {
      title: "List ledger group balance",
      description: "Group Summary closing balances for account groups as on a date.",
      inputSchema: z.object({
        company: companyField,
        toDate: isoDate,
        limit: z.number().int().min(1).max(10000).optional(),
      }),
    },
    async ({ company, toDate, limit }) => run(async () => getLedgerGroupBalance({ company, toDate, limit })),
  );

  server.registerTool(
    "list_ledger_stockwise_movement",
    {
      title: "List ledger stockwise movement",
      description:
        "Stock movement rows (Movement Analysis), useful when analysing inventory impact alongside ledger activity. Filter with nameContains.",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate,
        toDate: isoDate,
        nameContains: z.string().trim().max(200).optional(),
        limit: z.number().int().min(1).max(10000).optional(),
      }),
    },
    async ({ company, fromDate, toDate, nameContains, limit }) =>
      run(async () => {
        assertDateRange(fromDate, toDate);
        return getStockMovement({ company, fromDate, toDate, nameContains, limit });
      }),
  );

  server.registerTool(
    "list_ledger_profitability",
    {
      title: "List ledger profitability",
      description:
        "Profitability-style view from stock movement margins (Tally has no separate ledger profitability XML export on this build). Prefer for inventory-linked analysis.",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate,
        toDate: isoDate,
        limit: z.number().int().min(1).max(10000).optional(),
      }),
    },
    async ({ company, fromDate, toDate, limit }) =>
      run(async () => {
        assertDateRange(fromDate, toDate);
        return getStockProfitability({ company, fromDate, toDate, limit });
      }),
  );

  server.registerTool(
    "list_ledger_vouchers",
    {
      title: "List ledger vouchers",
      description: "Ledger voucher register for one ledger over a date range (Tally Ledger Vouchers report).",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate,
        toDate: isoDate,
        ledgerName: z.string().trim().min(1).max(256),
        limit: z.number().int().min(1).max(5000).optional(),
      }),
    },
    async ({ company, fromDate, toDate, ledgerName, limit }) =>
      run(async () => {
        assertDateRange(fromDate, toDate);
        return getLedgerVoucherRegister({ company, fromDate, toDate, ledgerName, limit });
      }),
  );

  server.registerTool(
    "summarise_ledger_balance",
    {
      title: "Summarise ledger balance",
      description: "Summarise non-zero ledger closing balances (open period) with optional name filter.",
      inputSchema: z.object({
        company: companyField,
        toDate: isoDate,
        nameContains: z.string().trim().max(200).optional(),
        limit: z.number().int().min(1).max(10000).optional(),
      }),
    },
    async ({ company, toDate, nameContains, limit }) =>
      run(async () => summariseLedgerBalance({ company, toDate, nameContains, limit })),
  );

  // —— Voucher summary / financial reports ————————————————
  server.registerTool(
    "summarise_transaction_vouchers",
    {
      title: "Summarise transaction vouchers",
      description: "Statistics report plus voucher-type counts from the day-book style voucher list for a period.",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate,
        toDate: isoDate,
      }),
    },
    async ({ company, fromDate, toDate }) =>
      run(async () => {
        assertDateRange(fromDate, toDate);
        return summariseTransactionVouchers({ company, fromDate, toDate });
      }),
  );

  server.registerTool(
    "financial_statements_report",
    {
      title: "Financial statements report",
      description: "Combined Balance Sheet + Profit and Loss for a date range.",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate,
        toDate: isoDate,
        limit: z.number().int().min(1).max(10000).optional(),
      }),
    },
    async ({ company, fromDate, toDate, limit }) =>
      run(async () => {
        assertDateRange(fromDate, toDate);
        return getFinancialStatements({ company, fromDate, toDate, limit });
      }),
  );

  server.registerTool(
    "ratio_analysis_report",
    {
      title: "Ratio analysis report",
      description: "Tally Ratio Analysis values (liquidity, turnover, profitability ratios, etc.).",
      inputSchema: z.object({
        company: companyField,
        toDate: isoDate,
      }),
    },
    async ({ company, toDate }) => run(async () => getRatioAnalysis({ company, toDate })),
  );

  server.registerTool(
    "cash_fund_flow_report",
    {
      title: "Cash and fund flow report",
      description: "Monthly Cash Flow or Funds Flow statement from Tally.",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate,
        toDate: isoDate,
        kind: z.enum(["Cash Flow", "Funds Flow"]).default("Cash Flow"),
      }),
    },
    async ({ company, fromDate, toDate, kind }) =>
      run(async () => {
        assertDateRange(fromDate, toDate);
        return getCashOrFundFlow(kind, { company, fromDate, toDate });
      }),
  );

  server.registerTool(
    "cash_fund_flow_summary_report",
    {
      title: "Cash and fund flow summary report",
      description: "Cash Flow Projection summary particulars from Tally.",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate,
        toDate: isoDate,
      }),
    },
    async ({ company, fromDate, toDate }) =>
      run(async () => {
        assertDateRange(fromDate, toDate);
        return getCashOrFundFlow("Cash Flow Projection", { company, fromDate, toDate });
      }),
  );

  server.registerTool(
    "statistics_report",
    {
      title: "Statistics report",
      description: "Tally Statistics: voucher counts by type (direct and cancelled) for a period.",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate,
        toDate: isoDate,
      }),
    },
    async ({ company, fromDate, toDate }) =>
      run(async () => {
        assertDateRange(fromDate, toDate);
        return getStatisticsReport({ company, fromDate, toDate });
      }),
  );

  // —— Exported file utility ————————————————————————————————
  server.registerTool(
    "ask_exported_file",
    {
      title: "Ask about an exported file",
      description:
        "Read a local exported Tally file (XML/CSV/TXT/JSON) from disk and return a short structural summary plus an excerpt so Claude can answer questions about it. Does not upload the file anywhere.",
      inputSchema: z.object({
        filePath: z.string().trim().min(1).max(1000).describe("Absolute or workspace-relative path to the exported file."),
        question: z.string().trim().max(1000).optional().describe("Optional question to focus the excerpt."),
        maxChars: z.number().int().min(500).max(100000).optional(),
      }),
    },
    async ({ filePath, question, maxChars }) =>
      run(async () => {
        const resolved = path.resolve(filePath);
        const stat = await fs.stat(resolved);
        if (!stat.isFile()) throw new Error(`Not a file: ${resolved}`);
        if (stat.size > 20 * 1024 * 1024) throw new Error("File is larger than 20 MB; export a smaller slice.");
        const raw = await fs.readFile(resolved, "utf8");
        const limit = maxChars ?? 12000;
        const lower = raw.toLowerCase();
        let excerpt = raw.slice(0, limit);
        if (question) {
          const needle = question.toLowerCase().split(/\s+/).find((word) => word.length > 3);
          if (needle) {
            const idx = lower.indexOf(needle);
            if (idx >= 0) {
              const start = Math.max(0, idx - 400);
              excerpt = raw.slice(start, start + limit);
            }
          }
        }
        const kind = resolved.toLowerCase().endsWith(".xml")
          ? "xml"
          : resolved.toLowerCase().endsWith(".csv")
            ? "csv"
            : resolved.toLowerCase().endsWith(".json")
              ? "json"
              : "text";
        return {
          filePath: resolved,
          sizeBytes: stat.size,
          kind,
          lineCount: raw.split(/\r?\n/).length,
          question: question ?? null,
          excerpt,
          note: "Answer using the excerpt and structure. For live Tally data prefer the other MCP tools.",
        };
      }),
  );
}

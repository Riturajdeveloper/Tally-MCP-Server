import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { getBuiltInReport, getLedgerBalance, getOutstandingBills } from "../tally/reports.js";
import { assertDateRange } from "../tally/values.js";

const companyField = z
  .string()
  .trim()
  .max(256)
  .optional()
  .describe("Company name loaded in Tally. Omit it to use the company that is active in Tally.");

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");

type RunFn = (work: () => Promise<unknown>) => Promise<{ content: { type: "text"; text: string }[]; isError?: true }>;

export function registerReportTools(server: McpServer, run: RunFn): void {
  server.registerTool(
    "get_balance_sheet",
    {
      title: "Get balance sheet",
      description:
        "Read the Balance Sheet from Tally for a date range. Dates past the company period end are clamped. Negative amounts are debit and positive amounts are credit. If the user asks for a table or graph, follow up with present_data (or present_table / present_chart) using these rows.",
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
        return getBuiltInReport("Balance Sheet", { company, fromDate, toDate, limit });
      }),
  );

  server.registerTool(
    "get_profit_loss",
    {
      title: "Get profit and loss",
      description:
        "Read the Profit and Loss account from Tally for a date range. Dates past the company period end are clamped. Negative amounts are debit and positive amounts are credit. If the user asks for a table or graph, follow up with present_data using these rows.",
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
        return getBuiltInReport("Profit and Loss", { company, fromDate, toDate, limit });
      }),
  );

  server.registerTool(
    "get_stock_summary",
    {
      title: "Get stock summary",
      description:
        "Read stock summary / stock item closing positions from Tally for a date range. If the user asks for a table or graph, follow up with present_data using these rows.",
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
        return getBuiltInReport("Stock Summary", { company, fromDate, toDate, limit });
      }),
  );

  server.registerTool(
    "get_bills_outstanding",
    {
      title: "Get bills outstanding",
      description: "Read bill-wise receivables or payables outstanding as on a date.",
      inputSchema: z.object({
        company: companyField,
        toDate: isoDate,
        nature: z.enum(["receivable", "payable"]).describe("receivable = debtors bills, payable = creditors bills."),
        limit: z.number().int().min(1).max(10000).optional(),
      }),
    },
    async ({ company, toDate, nature, limit }) =>
      run(async () => getOutstandingBills({ company, toDate, nature, limit })),
  );

  server.registerTool(
    "get_ledger_balance",
    {
      title: "Get ledger balance",
      description: "Get one ledger's closing balance as on a date. Negative = debit, positive = credit.",
      inputSchema: z.object({
        company: companyField,
        ledgerName: z.string().trim().min(1).max(256),
        toDate: isoDate,
      }),
    },
    async ({ company, ledgerName, toDate }) => run(async () => getLedgerBalance({ company, ledgerName, toDate })),
  );
}

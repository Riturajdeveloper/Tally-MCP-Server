import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { configFilePath, deleteTrialBalanceConfig, listTrialBalanceConfigs, saveTrialBalanceConfig } from "./config/store.js";
import { TRIAL_BALANCE_COLUMN_IDS, TRIAL_BALANCE_COLUMNS, normalizeColumns } from "./config/settings.js";
import { listCompanies } from "./tally/companies.js";
import {
  MASTER_COLLECTIONS,
  applyListWindow,
  clampLimit,
  getLedger,
  listLedgers,
  listMasters,
  type MasterCollection,
} from "./tally/masters.js";
import { TallyError } from "./tally/client.js";
import { getTrialBalance } from "./tally/trial-balance.js";
import { assertDateRange } from "./tally/values.js";
import { listVouchers } from "./tally/vouchers.js";
import { WriteBlockedError } from "./tally/write/confirm.js";
import { registerAnalyticsTools } from "./tools/analytics-tools.js";
import { registerPresentTools } from "./tools/present-tools.js";
import { registerReportTools } from "./tools/report-tools.js";
import { registerWriteTools } from "./tools/write-tools.js";

const companyField = z
  .string()
  .trim()
  .max(256)
  .optional()
  .describe("Company name loaded in Tally. Omit it to use the company that is active in Tally.");

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");

const columnField = z
  .array(z.enum(TRIAL_BALANCE_COLUMN_IDS))
  .min(1)
  .optional()
  .describe("Columns for this call. When present, they replace the saved layout and the built-in columns. name is always included.");

const configNameField = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/, "Start with a letter or number and use up to 40 letters, numbers, hyphens, or underscores.")
  .describe("Name of a Trial Balance layout saved on this computer.");

const masterCollectionField = z.enum([
  "group",
  "vouchertype",
  "unit",
  "godown",
  "stockgroup",
  "stockitem",
  "costcategory",
  "costcentre",
  "currency",
  "attendancetype",
]);

export function createServer(): McpServer {
  const server = new McpServer({
    name: "tallyprime-mcp",
    version: "0.5.0",
  });

  server.registerTool(
    "list_companies",
    {
      title: "List open companies",
      description:
        "List companies loaded in the running TallyPrime instance. A company has to be open in Tally before its ledgers or reports can be read. Company files that are only on disk are not listed.",
      inputSchema: z.object({}),
    },
    async () => run(() => listCompanies().then((companies) => ({ count: companies.length, companies }))),
  );

  server.registerTool(
    "list_ledgers",
    {
      title: "List ledgers",
      description:
        "List ledgers in Tally, including the parent group, bill-wise setting, and opening and closing balances for the period currently open in the company. A negative balance is debit and a positive balance is credit. This list is summary-only. For mailing name, address, state, PIN, GSTIN, phone, email and related party details, use get_ledger. For a chosen date range, use get_trial_balance.",
      inputSchema: z.object({
        company: companyField,
        nameContains: z.string().trim().max(200).optional().describe("Keep ledgers whose name contains this text."),
        limit: z.number().int().min(1).max(10000).optional().describe("Maximum rows to return. Defaults to 1000."),
      }),
    },
    async ({ company, nameContains, limit }) =>
      run(async () => {
        const ledgers = await listLedgers({ company: present(company) });
        const window = applyListWindow(ledgers, { nameContains, limit: clampLimit(limit) });
        return {
          company: present(company) ?? null,
          signConvention: "A negative balance is debit and a positive balance is credit. Balances follow the period currently open in Tally.",
          hint: "Call get_ledger with the ledger name to read mailing address, GSTIN, contact and other party details.",
          count: window.rows.length,
          total: window.total,
          truncated: window.truncated,
          ledgers: window.rows,
        };
      }),
  );

  server.registerTool(
    "get_ledger",
    {
      title: "Get ledger details",
      description:
        "Read one ledger in full from Tally: name, aliases, parent, balances, bill-wise, mailing name, address lines, country, state, PIN, phone, mobile, fax, contact person, email, credit period, income-tax number, and GST registration (type, GSTIN, place of supply). Use this when the user asks for address or GST details of a party/ledger. list_ledgers only returns a short summary.",
      inputSchema: z.object({
        company: companyField,
        name: z.string().trim().min(1).max(256).describe("Exact ledger name, for example Abc Party."),
      }),
    },
    async ({ company, name }) =>
      run(async () => {
        const ledger = await getLedger(name, present(company));
        return {
          company: present(company) ?? null,
          signConvention: "A negative balance is debit and a positive balance is credit. Balances follow the period currently open in Tally.",
          ledger,
        };
      }),
  );

  server.registerTool(
    "list_masters",
    {
      title: "List masters",
      description: `List master names in Tally for one collection: ${Object.entries(MASTER_COLLECTIONS)
        .map(([id, item]) => `${id} (${item.label})`)
        .join(", ")}. Use this to confirm a group, voucher type, stock item, or other master before referring to it by name.`,
      inputSchema: z.object({
        collection: masterCollectionField.describe("Which master list to read."),
        company: companyField,
        nameContains: z.string().trim().max(200).optional().describe("Keep masters whose name contains this text."),
        limit: z.number().int().min(1).max(10000).optional().describe("Maximum rows to return. Defaults to 1000."),
      }),
    },
    async ({ collection, company, nameContains, limit }) =>
      run(async () => {
        const masters = await listMasters(collection as MasterCollection, { company: present(company) });
        const window = applyListWindow(masters, { nameContains, limit: clampLimit(limit) });
        return {
          collection,
          label: MASTER_COLLECTIONS[collection as MasterCollection].label,
          company: present(company) ?? null,
          count: window.rows.length,
          total: window.total,
          truncated: window.truncated,
          masters: window.rows,
        };
      }),
  );

  server.registerTool(
    "list_vouchers",
    {
      title: "List vouchers",
      description:
        "List vouchers from Tally for a date range (voucher register / journal register / day book style listing). Optional filters: voucher type (Journal, Payment, Receipt, Contra), voucher number, narration text. Always use this before delete_vouchers so the voucher number matches what Tally shows.",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate.describe("Period start in YYYY-MM-DD."),
        toDate: isoDate.describe("Period end in YYYY-MM-DD."),
        voucherType: z.string().trim().max(100).optional().describe("For example Journal, Payment, Receipt, Contra."),
        voucherNumber: z.string().trim().max(64).optional(),
        narrationContains: z.string().trim().max(200).optional(),
        limit: z.number().int().min(1).max(1000).optional().describe("Maximum vouchers to return. Defaults to 200."),
      }),
    },
    async ({ company, fromDate, toDate, voucherType, voucherNumber, narrationContains, limit }) =>
      run(async () => {
        assertDateRange(fromDate, toDate);
        const vouchers = await listVouchers({
          company: present(company),
          fromDate,
          toDate,
          voucherType: present(voucherType),
          voucherNumber: present(voucherNumber),
          narrationContains: present(narrationContains),
          limit,
        });
        return {
          company: present(company) ?? null,
          fromDate,
          toDate,
          count: vouchers.length,
          vouchers,
        };
      }),
  );

  server.registerTool(
    "get_trial_balance",
    {
      title: "Get trial balance",
      description:
        "Read a ledger-wise Trial Balance from Tally for a date range. Rows are ledgers, so group headings are omitted and the rows can be summed. A negative balance is debit and a positive balance is credit. Debit and credit columns are period totals and are positive. Dates past the company period end are clamped automatically (Tally drops the connection otherwise). Pass configName to apply a saved column layout. Pass columns, hideZero, or group on this call to override that layout for this request only. With no configName and no columns, the columns are name, parent, opening_balance, debit, credit, and closing_balance. If the user asks for a table or graph, call present_data (or present_table / present_chart) with these rows.",
      inputSchema: z.object({
        company: companyField,
        fromDate: isoDate.describe("Period start in YYYY-MM-DD."),
        toDate: isoDate.describe("Period end in YYYY-MM-DD."),
        configName: configNameField.optional().describe("Saved layout to apply before the overrides on this call."),
        columns: columnField,
        hideZero: z.boolean().optional().describe("Omit ledgers whose opening, debit, credit, and closing amounts are all zero."),
        group: z
          .string()
          .trim()
          .max(256)
          .optional()
          .describe("Keep ledgers under this group, including subgroups. Pass an empty string to clear a group stored in the saved layout."),
        nameContains: z.string().trim().max(200).optional().describe("Keep ledgers whose name contains this text."),
        limit: z.number().int().min(1).max(10000).optional().describe("Maximum ledger rows to return."),
      }),
    },
    async (input) =>
      run(async () => {
        assertDateRange(input.fromDate, input.toDate);
        return getTrialBalance({
          company: present(input.company),
          fromDate: input.fromDate,
          toDate: input.toDate,
          configName: input.configName,
          columns: input.columns,
          hideZero: input.hideZero,
          group: input.group,
          nameContains: input.nameContains,
          limit: clampLimit(input.limit),
        });
      }),
  );

  server.registerTool(
    "list_report_configs",
    {
      title: "List report layouts",
      description:
        "List the Trial Balance columns that can be requested and the layouts saved on this computer. A layout chooses columns and can hide zero rows or preset a group. get_trial_balance applies a layout through configName, then replaces any columns, hideZero, or group passed on that call.",
      inputSchema: z.object({}),
    },
    async () =>
      run(async () => ({
        configFile: configFilePath(),
        columns: TRIAL_BALANCE_COLUMNS,
        builtIn: {
          columns: ["name", "parent", "opening_balance", "debit", "credit", "closing_balance"],
          hideZero: false,
        },
        configs: await listTrialBalanceConfigs(),
      })),
  );

  server.registerTool(
    "save_report_config",
    {
      title: "Save a report layout",
      description:
        "Save a named Trial Balance layout on this computer. It stores columns, whether zero rows are hidden, and an optional group. It does not change any company, ledger, or voucher in Tally. A later get_trial_balance call can load it with configName and can still override columns, hideZero, or group for that one call.",
      inputSchema: z.object({
        name: configNameField,
        columns: z.array(z.enum(TRIAL_BALANCE_COLUMN_IDS)).min(1).describe("Columns to keep in this layout."),
        hideZero: z.boolean().optional().describe("Hide ledgers whose opening, debit, credit, and closing amounts are all zero."),
        group: z.string().trim().max(256).optional().describe("Preset group filter, including subgroups. Omit it to save no group filter."),
      }),
    },
    async ({ name, columns, hideZero, group }) =>
      run(async () => {
        const saved = await saveTrialBalanceConfig({
          name,
          columns: normalizeColumns(columns),
          hideZero: hideZero ?? false,
          updatedAt: new Date().toISOString(),
          ...(group?.trim() ? { group: group.trim() } : {}),
        });
        return { configFile: configFilePath(), config: saved };
      }),
  );

  server.registerTool(
    "delete_report_config",
    {
      title: "Delete a report layout",
      description: "Delete a saved Trial Balance layout from this computer. This does not delete a ledger, voucher, group, or company in Tally.",
      inputSchema: z.object({
        name: configNameField,
      }),
    },
    async ({ name }) =>
      run(async () => {
        const deleted = await deleteTrialBalanceConfig(name);
        if (!deleted) throw new Error(`No saved Trial Balance layout is named "${name}".`);
        return { name, deleted: true, configFile: configFilePath() };
      }),
  );

  registerReportTools(server, run);
  registerAnalyticsTools(server, run);
  registerPresentTools(server, run);
  registerWriteTools(server, run);

  return server;
}

function present(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

async function run(work: () => Promise<unknown>) {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await work(), null, 2) }] };
  } catch (error) {
    const message =
      error instanceof WriteBlockedError || error instanceof TallyError || error instanceof Error
        ? error.message
        : String(error);
    return { content: [{ type: "text" as const, text: message }], isError: true as const };
  }
}

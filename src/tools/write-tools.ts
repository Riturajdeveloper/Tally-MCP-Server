import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { requireConfirm } from "../tally/write/confirm.js";
import {
  createGroups,
  createLedgers,
  createStockItems,
  createVouchers,
  deleteMasters,
  deleteVouchers,
  updateGroups,
  updateLedgers,
  updateStockItems,
  updateVouchers,
} from "../tally/write/operations.js";
import { DELETABLE_MASTER_TAGS } from "../tally/write/xml.js";
import { toTallyDate } from "../tally/values.js";

const companyField = z
  .string()
  .trim()
  .max(256)
  .optional()
  .describe("Company name loaded in Tally. Omit it to use the company that is active in Tally.");

const confirmField = z
  .boolean()
  .optional()
  .describe(
    "Must be true to send the change to Tally. Omit it or set false to preview only. No create, update, or delete runs until confirm is true.",
  );

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");

const ledgerObject = z.object({
  name: z.string().trim().min(1).max(256).describe("Ledger name to create, or the new name when renaming."),
  currentName: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .optional()
    .describe("Existing ledger name when updating or renaming. Required for update when the name is changing."),
  parent: z.string().trim().min(1).max(256).optional().describe("Parent group. Required when creating."),
  openingBalance: z
    .number()
    .optional()
    .describe("Opening balance. Negative is debit and positive is credit."),
  isBillWise: z.boolean().optional().describe("Turn bill-by-bill on or off."),
  billCreditPeriodDays: z.number().int().min(0).max(3650).optional().describe("Credit period in days when bill-wise is on."),
  mailingName: z.string().trim().max(256).optional(),
  country: z.string().trim().max(100).optional(),
  state: z.string().trim().max(100).optional(),
  pincode: z.string().trim().max(20).optional(),
  address: z.array(z.string().trim().max(200)).max(5).optional(),
  gstin: z.string().trim().max(20).optional(),
  gstRegistrationType: z.string().trim().max(100).optional().describe("For example Regular, Composition, Unregistered."),
  placeOfSupply: z.string().trim().max(100).optional(),
});

const bankAllocation = z.object({
  amount: z.number().describe("Signed bank allocation amount. Same sign convention as the cash/bank line."),
  transactionType: z
    .enum(["ATM", "Card", "Cash", "Cheque/DD", "ECS", "e-Fund Transfer", "Electronic Cheque", "Electronic DD/PO", "UPI", "Others"])
    .describe("Bank instrument type."),
  instrumentDate: isoDate.optional(),
  instrumentNumber: z.string().trim().max(64).optional(),
  bankName: z.string().trim().max(100).optional(),
  virtualPaymentAddress: z.string().trim().max(100).optional().describe("Required for UPI when applicable."),
});

const accountingLine = z.object({
  ledgerName: z.string().trim().min(1).max(256),
  amount: z.number().describe("Negative = debit, positive = credit. All lines on a voucher must sum to zero."),
  isPartyLedger: z.boolean().optional().describe("Mark the party/customer/supplier line on an inventory invoice."),
  bankAllocations: z.array(bankAllocation).optional(),
  costCentreAllocations: z
    .array(
      z.object({
        costCentre: z.string().trim().min(1).max(256),
        amount: z.number(),
        category: z.string().trim().max(256).optional().describe('Defaults to "Primary Cost Category".'),
      }),
    )
    .optional()
    .describe("Optional cost-centre split, useful for Payroll."),
});

const inventoryLine = z.object({
  stockItemName: z.string().trim().min(1).max(256).describe("Exact stock item name in Tally."),
  quantity: z.number().describe("Quantity billed. Use positive numbers."),
  rate: z.number().optional().describe("Rate per unit, before GST. Defaults to 0 for notes/physical stock when omitted."),
  amount: z.number().optional().describe("Defaults to quantity × rate."),
  unit: z.string().trim().max(50).optional().describe('Unit as in Tally, for example "nos". Defaults to nos.'),
  godown: z.string().trim().max(256).optional().describe('Defaults to "Main Location".'),
  orderDueDate: isoDate.optional().describe("Due date on Sales/Purchase Order lines. Defaults to voucher date."),
  accountingLedgerName: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .optional()
    .describe("Required for Sales/Purchase/Credit Note/Debit Note invoices. Sales or Purchase ledger for the item value."),
});

const stockTransfer = z.object({
  stockItemName: z.string().trim().min(1).max(256),
  quantity: z.number(),
  rate: z.number().optional(),
  unit: z.string().trim().max(50).optional(),
  fromGodown: z.string().trim().max(256).optional().describe('Defaults to "Main Location".'),
  toGodown: z.string().trim().min(1).max(256).describe("Destination godown."),
});

const voucherGst = z.object({
  ratePercent: z.number().min(0).max(100).describe("GST rate on the taxable inventory total, for example 18."),
  taxType: z.enum(["cgst_sgst", "igst"]).describe("cgst_sgst splits the tax 50/50; igst uses one ledger."),
  cgstLedger: z.string().trim().max(256).optional().describe('Defaults to "CGST".'),
  sgstLedger: z.string().trim().max(256).optional().describe('Defaults to "SGST".'),
  igstLedger: z.string().trim().max(256).optional().describe('Defaults to "IGST".'),
});

const voucherObject = z
  .object({
    date: isoDate,
    voucherType: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .describe(
        "Any active Tally voucher type: Journal, Payment, Receipt, Contra, Sales, Purchase, Credit Note, Debit Note, Sales Order, Purchase Order, Delivery Note, Receipt Note, Rejections In, Stock Journal, Physical Stock, Payroll.",
      ),
    voucherNumber: z.string().trim().max(64).optional(),
    reference: z.string().trim().max(64).optional().describe("Order/reference number. Useful for Sales/Purchase Order."),
    narration: z.string().trim().max(1000).optional(),
    isOptional: z.boolean().optional().describe("Create as an optional voucher that does not affect books until made regular in Tally."),
    partyLedgerName: z
      .string()
      .trim()
      .min(1)
      .max(256)
      .optional()
      .describe("Customer or supplier for invoices, orders, Delivery/Receipt Note, Rejections In."),
    orderDate: isoDate.optional().describe("Order date for Sales/Purchase Order. Defaults to voucher date."),
    inventoryEntries: z
      .array(inventoryLine)
      .min(1)
      .max(50)
      .optional()
      .describe("Item lines for Sales/Purchase/Orders/Notes/Physical Stock."),
    stockTransfers: z
      .array(stockTransfer)
      .min(1)
      .max(50)
      .optional()
      .describe("Godown-to-godown lines for Stock Journal."),
    gst: voucherGst
      .optional()
      .describe("For Sales/Purchase invoices: auto-add CGST+SGST or IGST from the taxable total."),
    accountingEntry: z
      .array(accountingLine)
      .min(1)
      .max(50)
      .optional()
      .describe(
        "Ledger lines for Journal/Payment/Receipt/Contra/Payroll (min two). For item-wise Sales/Purchase, party and tax can be auto-built from partyLedgerName + gst.",
      ),
  })
  .superRefine((value, ctx) => {
    const type = value.voucherType.toLowerCase();
    const hasInventory = Boolean(value.inventoryEntries?.length);
    const hasTransfers = Boolean(value.stockTransfers?.length);
    const lines = value.accountingEntry?.length ?? 0;
    if (/stock journal/.test(type)) {
      if (!hasTransfers) ctx.addIssue({ code: "custom", message: "Stock Journal needs stockTransfers." });
      return;
    }
    if (/physical stock|sales order|purchase order|delivery note|receipt note|rejections in/.test(type)) {
      if (!hasInventory) ctx.addIssue({ code: "custom", message: `${value.voucherType} needs inventoryEntries.` });
      return;
    }
    if (!hasInventory && !hasTransfers && lines < 2) {
      ctx.addIssue({
        code: "custom",
        message:
          "Provide at least two accountingEntry lines, or inventoryEntries / stockTransfers for the matching voucher type.",
      });
    }
  });

const deletableCollection = z.enum([
  "group",
  "ledger",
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

type RunFn = (work: () => Promise<unknown>) => Promise<{ content: { type: "text"; text: string }[]; isError?: true }>;

export function registerWriteTools(server: McpServer, run: RunFn): void {
  server.registerTool(
    "create_ledgers",
    {
      title: "Create ledgers",
      description:
        "Create one or more ledgers in Tally. Requires a parent group that already exists. Set confirm to true to apply. Without confirm, returns a preview only. Negative openingBalance is debit and positive is credit.",
      inputSchema: z.object({
        company: companyField,
        confirm: confirmField,
        ledgers: z.array(ledgerObject).min(1).max(50),
      }),
    },
    async ({ company, confirm, ledgers }) =>
      run(async () => {
        const preview = {
          action: "create_ledgers",
          company: company ?? null,
          ledgers,
        };
        const deferred = requireConfirm(confirm, preview);
        if (deferred) return deferred.preview;
        const result = await createLedgers(ledgers, company);
        if (!result.result.ok) {
          throw new Error(`Tally import failed: ${result.result.summary}. ${result.result.lineErrors.join(" ")}`.trim());
        }
        return result;
      }),
  );

  server.registerTool(
    "update_ledgers",
    {
      title: "Update ledgers",
      description:
        "Update one or more existing ledgers in Tally (rename, parent, opening balance, bill-wise, mailing, GST). Use currentName when renaming. Set confirm to true to apply.",
      inputSchema: z.object({
        company: companyField,
        confirm: confirmField,
        ledgers: z.array(ledgerObject).min(1).max(50),
      }),
    },
    async ({ company, confirm, ledgers }) =>
      run(async () => {
        const preview = { action: "update_ledgers", company: company ?? null, ledgers };
        const deferred = requireConfirm(confirm, preview);
        if (deferred) return deferred.preview;
        const result = await updateLedgers(ledgers, company);
        if (!result.result.ok) {
          throw new Error(`Tally import failed: ${result.result.summary}. ${result.result.lineErrors.join(" ")}`.trim());
        }
        return result;
      }),
  );

  server.registerTool(
    "create_groups",
    {
      title: "Create groups",
      description: "Create account groups in Tally. Parent is required (use Primary for a top-level group). Set confirm to true to apply.",
      inputSchema: z.object({
        company: companyField,
        confirm: confirmField,
        groups: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(256),
              parent: z.string().trim().min(1).max(256).describe("Parent group name. Use Primary for top-level."),
            }),
          )
          .min(1)
          .max(50),
      }),
    },
    async ({ company, confirm, groups }) =>
      run(async () => {
        const preview = { action: "create_groups", company: company ?? null, groups };
        const deferred = requireConfirm(confirm, preview);
        if (deferred) return deferred.preview;
        const result = await createGroups(groups, company);
        if (!result.result.ok) throw new Error(`Tally import failed: ${result.result.summary}. ${result.result.lineErrors.join(" ")}`.trim());
        return result;
      }),
  );

  server.registerTool(
    "update_groups",
    {
      title: "Update groups",
      description: "Rename or re-parent account groups in Tally (overwrite/alter). Use currentName when renaming. Set confirm to true to apply.",
      inputSchema: z.object({
        company: companyField,
        confirm: confirmField,
        groups: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(256),
              currentName: z.string().trim().min(1).max(256).optional(),
              parent: z.string().trim().min(1).max(256).optional(),
            }),
          )
          .min(1)
          .max(50),
      }),
    },
    async ({ company, confirm, groups }) =>
      run(async () => {
        const preview = { action: "update_groups", company: company ?? null, groups };
        const deferred = requireConfirm(confirm, preview);
        if (deferred) return deferred.preview;
        const result = await updateGroups(groups, company);
        if (!result.result.ok) throw new Error(`Tally import failed: ${result.result.summary}. ${result.result.lineErrors.join(" ")}`.trim());
        return result;
      }),
  );

  server.registerTool(
    "create_stock_items",
    {
      title: "Create stock items",
      description: "Create stock items in Tally under a stock group. Set confirm to true to apply.",
      inputSchema: z.object({
        company: companyField,
        confirm: confirmField,
        items: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(256),
              parent: z.string().trim().min(1).max(256),
              baseUnits: z.string().trim().max(50).optional(),
              openingBalance: z.number().optional(),
              openingValue: z.number().optional(),
              openingRate: z.number().optional(),
            }),
          )
          .min(1)
          .max(50),
      }),
    },
    async ({ company, confirm, items }) =>
      run(async () => {
        const preview = { action: "create_stock_items", company: company ?? null, items };
        const deferred = requireConfirm(confirm, preview);
        if (deferred) return deferred.preview;
        const result = await createStockItems(items, company);
        if (!result.result.ok) throw new Error(`Tally import failed: ${result.result.summary}. ${result.result.lineErrors.join(" ")}`.trim());
        return result;
      }),
  );

  server.registerTool(
    "update_stock_items",
    {
      title: "Update stock items",
      description: "Update/overwrite stock items in Tally. Use currentName when renaming. Set confirm to true to apply.",
      inputSchema: z.object({
        company: companyField,
        confirm: confirmField,
        items: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(256),
              currentName: z.string().trim().min(1).max(256).optional(),
              parent: z.string().trim().min(1).max(256).optional(),
              baseUnits: z.string().trim().max(50).optional(),
              openingBalance: z.number().optional(),
              openingValue: z.number().optional(),
              openingRate: z.number().optional(),
            }),
          )
          .min(1)
          .max(50),
      }),
    },
    async ({ company, confirm, items }) =>
      run(async () => {
        const preview = { action: "update_stock_items", company: company ?? null, items };
        const deferred = requireConfirm(confirm, preview);
        if (deferred) return deferred.preview;
        const result = await updateStockItems(items, company);
        if (!result.result.ok) throw new Error(`Tally import failed: ${result.result.summary}. ${result.result.lineErrors.join(" ")}`.trim());
        return result;
      }),
  );

  server.registerTool(
    "delete_masters",
    {
      title: "Delete masters",
      description: `Delete masters in Tally when Tally allows it (unused ledgers, groups, stock items, and similar). Collection must be one of: ${Object.keys(DELETABLE_MASTER_TAGS).join(", ")}. Tally refuses masters that are used in vouchers or as parents. Companies cannot be deleted through this tool. Set confirm to true to apply.`,
      inputSchema: z.object({
        company: companyField,
        confirm: confirmField,
        collection: deletableCollection,
        names: z.array(z.string().trim().min(1).max(256)).min(1).max(50),
      }),
    },
    async ({ company, confirm, collection, names }) =>
      run(async () => {
        const preview = { action: "delete_masters", company: company ?? null, collection, names };
        const deferred = requireConfirm(confirm, preview);
        if (deferred) return deferred.preview;
        const result = await deleteMasters(collection, names, company);
        if (!result.result.ok) {
          throw new Error(
            `Tally could not delete: ${result.result.summary}. ${result.result.lineErrors.join(" ")} Masters used in vouchers or as parents usually cannot be deleted.`.trim(),
          );
        }
        return result;
      }),
  );

  server.registerTool(
    "create_vouchers",
    {
      title: "Create vouchers",
      description:
        "Create vouchers in Tally for all active types. Journal/Payment/Receipt/Contra/Payroll: accountingEntry (neg=Dr, pos=Cr). Sales/Purchase (+ Credit/Debit Note item-wise): partyLedgerName + inventoryEntries + optional gst. Sales/Purchase Order: partyLedgerName + inventoryEntries (order number auto if omitted). Delivery Note/Receipt Note/Rejections In: partyLedgerName + inventoryEntries. Stock Journal: stockTransfers (fromGodown→toGodown). Physical Stock: inventoryEntries. Set confirm true to apply.",
      inputSchema: z.object({
        company: companyField,
        confirm: confirmField,
        vouchers: z.array(voucherObject).min(1).max(20),
      }),
    },
    async ({ company, confirm, vouchers }) =>
      run(async () => {
        for (const voucher of vouchers) toTallyDate(voucher.date);
        const preview = { action: "create_vouchers", company: company ?? null, vouchers };
        const deferred = requireConfirm(confirm, preview);
        if (deferred) return deferred.preview;
        const result = await createVouchers(vouchers, company);
        if (!result.result.ok) {
          throw new Error(`Tally import failed: ${result.result.summary}. ${result.result.lineErrors.join(" ")}`.trim());
        }
        return result;
      }),
  );

  server.registerTool(
    "update_vouchers",
    {
      title: "Update vouchers",
      description:
        "Overwrite/alter existing accounting vouchers in Tally. Requires date, voucherType, voucherNumber, and a full replacement set of balancing ledger lines. Looks up the voucher first. Set confirm to true to apply.",
      inputSchema: z.object({
        company: companyField,
        confirm: confirmField,
        vouchers: z.array(voucherObject).min(1).max(20),
      }),
    },
    async ({ company, confirm, vouchers }) =>
      run(async () => {
        for (const voucher of vouchers) toTallyDate(voucher.date);
        const preview = { action: "update_vouchers", company: company ?? null, vouchers };
        const deferred = requireConfirm(confirm, preview);
        if (deferred) return deferred.preview;
        const result = await updateVouchers(vouchers, company);
        if (!result.result.ok) {
          throw new Error(`Tally import failed: ${result.result.summary}. ${result.result.lineErrors.join(" ")}`.trim());
        }
        return result;
      }),
  );

  server.registerTool(
    "delete_vouchers",
    {
      title: "Delete vouchers",
      description:
        "Delete vouchers in Tally by date, voucher type, and voucher number when Tally allows deletion. Looks up the voucher first. Always call list_vouchers first if the number is uncertain. Set confirm to true to apply.",
      inputSchema: z.object({
        company: companyField,
        confirm: confirmField,
        vouchers: z
          .array(
            z.object({
              date: isoDate,
              voucherType: z.string().trim().min(1).max(100),
              voucherNumber: z.string().trim().min(1).max(64),
            }),
          )
          .min(1)
          .max(20),
      }),
    },
    async ({ company, confirm, vouchers }) =>
      run(async () => {
        for (const voucher of vouchers) toTallyDate(voucher.date);
        const preview = { action: "delete_vouchers", company: company ?? null, vouchers };
        const deferred = requireConfirm(confirm, preview);
        if (deferred) return deferred.preview;
        const result = await deleteVouchers(vouchers, company);
        if (!result.result.ok) {
          throw new Error(
            `Tally could not delete the voucher(s): ${result.result.summary}. ${result.result.lineErrors.join(" ")}`.trim(),
          );
        }
        return result;
      }),
  );
}

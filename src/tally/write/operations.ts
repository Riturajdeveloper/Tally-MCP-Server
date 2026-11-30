import { postTallyXml } from "../client.js";
import { listLedgers, listMasters } from "../masters.js";
import { roundMoney } from "../values.js";
import { parseImportResponse, type ImportStatus } from "./response.js";
import { findVoucherMatch, listVouchers } from "../vouchers.js";
import {
  type DeletableMaster,
  type GroupWriteInput,
  type LedgerWriteInput,
  type StockItemWriteInput,
  type VoucherWriteInput,
  classifyVoucher,
  deleteMastersXml,
  groupImportXml,
  inventoryDirection,
  ledgerImportXml,
  stockItemImportXml,
  voucherDeleteXml,
  voucherImportXml,
} from "./xml.js";

export interface MutationResult {
  applied: true;
  company: string | null;
  result: ImportStatus;
}

export function assertBalanced(entries: { amount: number }[]): void {
  const total = entries.reduce((sum, entry) => sum + Math.round(entry.amount * 100), 0);
  if (total !== 0) {
    throw new Error(
      `Accounting lines must balance to zero. Current signed total is ${roundMoney(total / 100)}. Use negative amounts for debit and positive amounts for credit.`,
    );
  }
}

export function normalizeLedger(input: LedgerWriteInput): LedgerWriteInput {
  const name = input.name.trim();
  if (!name) throw new Error("Ledger name is required.");
  const currentName = input.currentName?.trim() || undefined;
  const parent = input.parent?.trim() || undefined;
  if (input.openingBalance !== undefined && !Number.isFinite(input.openingBalance)) {
    throw new Error("openingBalance must be a number. Negative is debit and positive is credit.");
  }
  return {
    ...input,
    name,
    ...(currentName ? { currentName } : {}),
    ...(parent ? { parent } : {}),
    ...(input.openingBalance !== undefined ? { openingBalance: roundMoney(input.openingBalance) } : {}),
  };
}

export function normalizeVoucher(input: VoucherWriteInput): VoucherWriteInput {
  const voucherType = input.voucherType.trim();
  if (!voucherType) throw new Error("voucherType is required.");
  const kind = classifyVoucher(voucherType);
  const partyLedgerName = input.partyLedgerName?.trim() || undefined;

  const inventoryEntries = (input.inventoryEntries ?? []).map((item) => {
    const stockItemName = item.stockItemName.trim();
    if (!stockItemName) throw new Error("Each inventory line needs stockItemName.");
    if (!Number.isFinite(item.quantity) || item.quantity === 0) {
      throw new Error(`Quantity for "${stockItemName}" must be a non-zero number.`);
    }
    const rate = item.rate ?? 0;
    if (!Number.isFinite(rate)) throw new Error(`Rate for "${stockItemName}" must be a number.`);
    const amount = roundMoney(item.amount ?? item.quantity * rate);
    if (kind === "invoice" && amount === 0) throw new Error(`Amount for "${stockItemName}" cannot be zero.`);
    const accountingLedgerName = item.accountingLedgerName?.trim();
    if (kind === "invoice" && !accountingLedgerName) {
      throw new Error(`Inventory line "${stockItemName}" needs accountingLedgerName (Sales or Purchase ledger).`);
    }
    return {
      stockItemName,
      quantity: item.quantity,
      rate: roundMoney(rate),
      amount: roundMoney(Math.abs(amount)),
      unit: (item.unit?.trim() || "nos").trim(),
      godown: (item.godown?.trim() || "Main Location").trim(),
      ...(accountingLedgerName ? { accountingLedgerName } : {}),
      ...(item.orderDueDate?.trim() ? { orderDueDate: item.orderDueDate.trim() } : {}),
    };
  });

  const stockTransfers = (input.stockTransfers ?? []).map((transfer) => {
    const stockItemName = transfer.stockItemName.trim();
    const toGodown = transfer.toGodown.trim();
    if (!stockItemName) throw new Error("Each stock transfer needs stockItemName.");
    if (!toGodown) throw new Error(`Stock transfer for "${stockItemName}" needs toGodown.`);
    if (!Number.isFinite(transfer.quantity) || transfer.quantity === 0) {
      throw new Error(`Quantity for "${stockItemName}" must be a non-zero number.`);
    }
    return {
      stockItemName,
      quantity: transfer.quantity,
      rate: roundMoney(transfer.rate ?? 0),
      unit: (transfer.unit?.trim() || "nos").trim(),
      fromGodown: (transfer.fromGodown?.trim() || "Main Location").trim(),
      toGodown,
    };
  });

  let accountingEntry = (input.accountingEntry ?? []).map((line) => {
    const ledgerName = line.ledgerName.trim();
    if (!ledgerName) throw new Error("Each accounting line needs a ledgerName.");
    if (!Number.isFinite(line.amount) || line.amount === 0) {
      throw new Error(`Amount for ledger "${ledgerName}" must be a non-zero number.`);
    }
    return {
      ledgerName,
      amount: roundMoney(line.amount),
      ...(line.isPartyLedger ? { isPartyLedger: true } : {}),
      ...(line.bankAllocations?.length
        ? {
            bankAllocations: line.bankAllocations.map((bank) => ({
              ...bank,
              amount: roundMoney(bank.amount),
              transactionType: bank.transactionType.trim(),
            })),
          }
        : {}),
      ...(line.costCentreAllocations?.length
        ? {
            costCentreAllocations: line.costCentreAllocations.map((centre) => ({
              costCentre: centre.costCentre.trim(),
              amount: roundMoney(centre.amount),
              ...(centre.category?.trim() ? { category: centre.category.trim() } : {}),
            })),
          }
        : {}),
    };
  });

  if (kind === "invoice" && inventoryEntries.length === 0) {
    if (accountingEntry.length < 2) {
      throw new Error(
        "Provide inventoryEntries for an item-wise invoice, or at least two accountingEntry lines for a ledger-only voucher.",
      );
    }
    assertBalanced(accountingEntry);
  } else if (kind === "invoice") {
    if (!partyLedgerName) {
      throw new Error("Item-wise Sales/Purchase vouchers need partyLedgerName (the customer or supplier).");
    }
    const taxable = roundMoney(inventoryEntries.reduce((sum, item) => sum + (item.amount ?? 0), 0));
    const direction = inventoryDirection(voucherType);
    const inventorySignedTotal = direction === "out" ? taxable : -taxable;

    if (input.gst) {
      const gstRate = input.gst.ratePercent;
      if (!Number.isFinite(gstRate) || gstRate < 0) throw new Error("gst.ratePercent must be a non-negative number.");
      const taxTotal = roundMoney((taxable * gstRate) / 100);
      const taxSign = direction === "out" ? 1 : -1;
      if (input.gst.taxType === "cgst_sgst") {
        const half = roundMoney(taxTotal / 2);
        const otherHalf = roundMoney(taxTotal - half);
        accountingEntry.push(
          { ledgerName: (input.gst.cgstLedger?.trim() || "CGST").trim(), amount: roundMoney(half * taxSign) },
          { ledgerName: (input.gst.sgstLedger?.trim() || "SGST").trim(), amount: roundMoney(otherHalf * taxSign) },
        );
      } else {
        accountingEntry.push({
          ledgerName: (input.gst.igstLedger?.trim() || "IGST").trim(),
          amount: roundMoney(taxTotal * taxSign),
        });
      }
    }

    if (!accountingEntry.some((line) => line.ledgerName.toLowerCase() === partyLedgerName.toLowerCase())) {
      const ledgerSum = accountingEntry.reduce((sum, line) => sum + line.amount, 0);
      const partyAmount = roundMoney(-(inventorySignedTotal + ledgerSum));
      if (partyAmount === 0) throw new Error("Party amount computed to zero. Check inventory amounts and tax lines.");
      accountingEntry = [{ ledgerName: partyLedgerName, amount: partyAmount, isPartyLedger: true }, ...accountingEntry];
    }

    assertBalanced([
      ...accountingEntry,
      ...inventoryEntries.map((item) => ({ amount: direction === "out" ? (item.amount ?? 0) : -(item.amount ?? 0) })),
    ]);
  } else if (kind === "order" || kind === "inventory_note") {
    if (!inventoryEntries.length) {
      throw new Error(`${voucherType} needs inventoryEntries with stock item, quantity and rate.`);
    }
    if (!partyLedgerName) throw new Error(`${voucherType} needs partyLedgerName.`);
  } else if (kind === "stock_journal") {
    if (!stockTransfers.length) {
      throw new Error("Stock Journal needs stockTransfers with stockItemName, quantity, fromGodown and toGodown.");
    }
  } else if (kind === "physical_stock") {
    if (!inventoryEntries.length) {
      throw new Error("Physical Stock needs inventoryEntries with stockItemName and quantity (rate optional).");
    }
  } else {
    if (accountingEntry.length < 2) {
      throw new Error(
        "A voucher needs at least two accountingEntry lines (or inventory/stock fields for the matching voucher type).",
      );
    }
    assertBalanced(accountingEntry);
  }

  let voucherNumber = input.voucherNumber?.trim() || undefined;
  if (kind === "order" && !voucherNumber) {
    voucherNumber = `MCP-${Date.now().toString().slice(-8)}`;
  }

  return {
    ...input,
    voucherType,
    accountingEntry,
    ...(partyLedgerName ? { partyLedgerName } : {}),
    ...(inventoryEntries.length ? { inventoryEntries } : {}),
    ...(stockTransfers.length ? { stockTransfers } : {}),
    ...(input.gst ? { gst: input.gst } : {}),
    ...(voucherNumber ? { voucherNumber } : {}),
    ...(input.reference?.trim() ? { reference: input.reference.trim() } : {}),
    ...(input.orderDate?.trim() ? { orderDate: input.orderDate.trim() } : {}),
    ...(input.narration?.trim() ? { narration: input.narration.trim() } : {}),
  };
}

export async function createLedgers(ledgers: LedgerWriteInput[], company?: string): Promise<MutationResult> {
  const normalized = ledgers.map(normalizeLedger);
  for (const ledger of normalized) {
    if (!ledger.parent) throw new Error(`Ledger "${ledger.name}" needs a parent group.`);
  }
  await assertParentsExist(
    normalized.map((ledger) => ledger.parent!).filter(Boolean),
    company,
  );
  const xml = ledgerImportXml("Create", normalized, company);
  const response = await postTallyXml(xml);
  return { applied: true, company: company ?? null, result: parseImportResponse(response) };
}

export async function updateLedgers(ledgers: LedgerWriteInput[], company?: string): Promise<MutationResult> {
  const normalized = ledgers.map(normalizeLedger);
  const existing = await listLedgers({ company });
  for (const ledger of normalized) {
    const key = ledger.currentName || ledger.name;
    if (!existing.some((row) => row.name === key)) {
      throw new Error(`Ledger "${key}" was not found. Use create_ledgers for a new ledger.`);
    }
  }
  const parents = normalized.map((ledger) => ledger.parent).filter((value): value is string => Boolean(value));
  if (parents.length) await assertParentsExist(parents, company);
  const xml = ledgerImportXml("Alter", normalized, company);
  const response = await postTallyXml(xml);
  return { applied: true, company: company ?? null, result: parseImportResponse(response) };
}

export async function deleteMasters(collection: DeletableMaster, names: string[], company?: string): Promise<MutationResult> {
  const cleaned = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  if (cleaned.length === 0) throw new Error("Pass at least one master name to delete.");
  if (collection === "ledger") {
    const existing = await listLedgers({ company });
    const missing = cleaned.filter((name) => !existing.some((row) => row.name === name));
    if (missing.length) throw new Error(`These ledgers were not found: ${missing.join(", ")}`);
  }
  const xml = deleteMastersXml(collection, cleaned, company);
  const response = await postTallyXml(xml);
  return { applied: true, company: company ?? null, result: parseImportResponse(response) };
}

export async function createGroups(groups: GroupWriteInput[], company?: string): Promise<MutationResult> {
  const normalized = groups.map((group) => {
    const name = group.name.trim();
    if (!name) throw new Error("Group name is required.");
    return {
      ...group,
      name,
      ...(group.currentName?.trim() ? { currentName: group.currentName.trim() } : {}),
      ...(group.parent?.trim() ? { parent: group.parent.trim() } : {}),
    };
  });
  for (const group of normalized) {
    if (!group.parent) throw new Error(`Group "${group.name}" needs a parent group (use Primary for a top-level group).`);
  }
  const xml = groupImportXml("Create", normalized, company);
  const response = await postTallyXml(xml);
  return { applied: true, company: company ?? null, result: parseImportResponse(response) };
}

export async function updateGroups(groups: GroupWriteInput[], company?: string): Promise<MutationResult> {
  const normalized = groups.map((group) => {
    const name = group.name.trim();
    if (!name) throw new Error("Group name is required.");
    return {
      ...group,
      name,
      ...(group.currentName?.trim() ? { currentName: group.currentName.trim() } : {}),
      ...(group.parent?.trim() ? { parent: group.parent.trim() } : {}),
    };
  });
  const xml = groupImportXml("Alter", normalized, company);
  const response = await postTallyXml(xml);
  return { applied: true, company: company ?? null, result: parseImportResponse(response) };
}

export async function createStockItems(items: StockItemWriteInput[], company?: string): Promise<MutationResult> {
  const normalized = items.map(normalizeStockItem);
  for (const item of normalized) {
    if (!item.parent) throw new Error(`Stock item "${item.name}" needs a parent stock group.`);
  }
  const xml = stockItemImportXml("Create", normalized, company);
  const response = await postTallyXml(xml);
  return { applied: true, company: company ?? null, result: parseImportResponse(response) };
}

export async function updateStockItems(items: StockItemWriteInput[], company?: string): Promise<MutationResult> {
  const normalized = items.map(normalizeStockItem);
  const xml = stockItemImportXml("Alter", normalized, company);
  const response = await postTallyXml(xml);
  return { applied: true, company: company ?? null, result: parseImportResponse(response) };
}

function normalizeStockItem(item: StockItemWriteInput): StockItemWriteInput {
  const name = item.name.trim();
  if (!name) throw new Error("Stock item name is required.");
  return {
    ...item,
    name,
    ...(item.currentName?.trim() ? { currentName: item.currentName.trim() } : {}),
    ...(item.parent?.trim() ? { parent: item.parent.trim() } : {}),
    ...(item.baseUnits?.trim() ? { baseUnits: item.baseUnits.trim() } : {}),
  };
}

export async function createVouchers(vouchers: VoucherWriteInput[], company?: string): Promise<MutationResult> {
  const normalized = vouchers.map(normalizeVoucher);
  await assertLedgersExist(
    normalized.flatMap((voucher) => [
      ...(voucher.accountingEntry ?? []).map((line) => line.ledgerName),
      ...(voucher.inventoryEntries ?? []).flatMap((item) => (item.accountingLedgerName ? [item.accountingLedgerName] : [])),
      ...(voucher.partyLedgerName ? [voucher.partyLedgerName] : []),
    ]),
    company,
  );
  await assertStockItemsExist(
    normalized.flatMap((voucher) => [
      ...(voucher.inventoryEntries ?? []).map((item) => item.stockItemName),
      ...(voucher.stockTransfers ?? []).map((item) => item.stockItemName),
    ]),
    company,
  );
  const xml = voucherImportXml("Create", normalized, company);
  const response = await postTallyXml(xml);
  return { applied: true, company: company ?? null, result: parseImportResponse(response) };
}

export async function updateVouchers(vouchers: VoucherWriteInput[], company?: string): Promise<MutationResult> {
  const normalized = vouchers.map(normalizeVoucher);
  for (const voucher of normalized) {
    if (!voucher.voucherNumber?.trim()) {
      throw new Error("update_vouchers needs voucherNumber with date and voucherType so Tally can overwrite the existing voucher.");
    }
    const listed = await listVouchers({
      company,
      fromDate: voucher.date,
      toDate: voucher.date,
      voucherType: voucher.voucherType,
      voucherNumber: voucher.voucherNumber,
      limit: 5,
    });
    if (!findVoucherMatch(listed, { date: voucher.date, voucherType: voucher.voucherType, voucherNumber: voucher.voucherNumber })) {
      throw new Error(
        `No ${voucher.voucherType} voucher number ${voucher.voucherNumber} was found on ${voucher.date}. Use list_vouchers first.`,
      );
    }
  }
  await assertLedgersExist(
    normalized.flatMap((voucher) => [
      ...(voucher.accountingEntry ?? []).map((line) => line.ledgerName),
      ...(voucher.inventoryEntries ?? []).flatMap((item) => (item.accountingLedgerName ? [item.accountingLedgerName] : [])),
      ...(voucher.partyLedgerName ? [voucher.partyLedgerName] : []),
    ]),
    company,
  );
  await assertStockItemsExist(
    normalized.flatMap((voucher) => [
      ...(voucher.inventoryEntries ?? []).map((item) => item.stockItemName),
      ...(voucher.stockTransfers ?? []).map((item) => item.stockItemName),
    ]),
    company,
  );
  const xml = voucherImportXml("Alter", normalized, company);
  const response = await postTallyXml(xml);
  return { applied: true, company: company ?? null, result: parseImportResponse(response) };
}

export interface VoucherDeleteInput {
  date: string;
  voucherType: string;
  voucherNumber: string;
}

export async function deleteVouchers(vouchers: VoucherDeleteInput[], company?: string): Promise<MutationResult> {
  const resolved = [];
  for (const voucher of vouchers) {
    const voucherType = voucher.voucherType.trim();
    const voucherNumber = voucher.voucherNumber.trim();
    if (!voucherType || !voucherNumber) {
      throw new Error("Each voucher to delete needs voucherType, voucherNumber, and date so Tally can find it.");
    }
    const listed = await listVouchers({
      company,
      fromDate: voucher.date,
      toDate: voucher.date,
      voucherType,
      voucherNumber,
      limit: 20,
    });
    const match = findVoucherMatch(listed, { date: voucher.date, voucherType, voucherNumber });
    if (!match) {
      throw new Error(
        `No ${voucherType} voucher number ${voucherNumber} was found on ${voucher.date}. Use list_vouchers for that date range and check the voucher number in Tally (for example the Nov depreciation entry is Journal 2, not 12).`,
      );
    }
    resolved.push({
      date: voucher.date,
      voucherType,
      voucherNumber,
      masterId: match.masterId ?? undefined,
      remoteId: match.remoteId ?? match.guid ?? undefined,
    });
  }
  const xml = voucherDeleteXml(resolved, company);
  const response = await postTallyXml(xml);
  return { applied: true, company: company ?? null, result: parseImportResponse(response) };
}

async function assertParentsExist(parents: string[], company?: string): Promise<void> {
  const groups = await listMasters("group", { company });
  const missing = [...new Set(parents)].filter((parent) => !groups.some((group) => group.name === parent));
  if (missing.length) {
    throw new Error(
      `These parent groups were not found in Tally: ${missing.join(", ")}. Create or rename the group first, or pick an existing group from list_masters.`,
    );
  }
}

async function assertLedgersExist(names: string[], company?: string): Promise<void> {
  const ledgers = await listLedgers({ company });
  const missing = [...new Set(names)].filter((name) => !ledgers.some((ledger) => ledger.name === name));
  if (missing.length) {
    throw new Error(`These ledgers were not found in Tally: ${missing.join(", ")}. Create them first with create_ledgers.`);
  }
}

async function assertStockItemsExist(names: string[], company?: string): Promise<void> {
  const cleaned = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  if (cleaned.length === 0) return;
  const items = await listMasters("stockitem", { company });
  const missing = cleaned.filter((name) => !items.some((item) => item.name.toLowerCase() === name.toLowerCase()));
  if (missing.length) {
    throw new Error(
      `These stock items were not found in Tally: ${missing.join(", ")}. Create them first with create_stock_items, or check the exact name with list_masters collection stockitem.`,
    );
  }
}

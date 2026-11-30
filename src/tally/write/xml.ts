import { escapeXml, toTallyDate } from "../values.js";

function companyBlock(company?: string): string {
  if (!company) return "";
  return `<STATICVARIABLES>
        <SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY>
      </STATICVARIABLES>`;
}

function isoToTallyCompact(isoDate: string): string {
  const pretty = toTallyDate(isoDate);
  const match = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(pretty);
  if (!match) throw new Error(`Cannot convert ${isoDate} for Tally import.`);
  const months: Record<string, string> = {
    Jan: "01",
    Feb: "02",
    Mar: "03",
    Apr: "04",
    May: "05",
    Jun: "06",
    Jul: "07",
    Aug: "08",
    Sep: "09",
    Oct: "10",
    Nov: "11",
    Dec: "12",
  };
  const day = match[1];
  const monthName = match[2];
  const year = match[3];
  const month = monthName ? months[monthName] : undefined;
  if (!day || !month || !year) throw new Error(`Cannot convert ${isoDate} for Tally import.`);
  return `${year}${month}${day.padStart(2, "0")}`;
}

export interface LedgerWriteInput {
  name: string;
  /** Existing ledger name when renaming or altering. Defaults to name. */
  currentName?: string;
  parent?: string;
  openingBalance?: number;
  isBillWise?: boolean;
  billCreditPeriodDays?: number;
  mailingName?: string;
  country?: string;
  state?: string;
  pincode?: string;
  address?: string[];
  gstin?: string;
  gstRegistrationType?: string;
  placeOfSupply?: string;
  mailingApplicableFrom?: string;
  gstApplicableFrom?: string;
}

export function ledgerImportXml(action: "Create" | "Alter", ledgers: LedgerWriteInput[], company?: string): string {
  const messages = ledgers
    .map((ledger) => {
      const keyName = escapeXml(ledger.currentName?.trim() || ledger.name);
      const parts = [
        `<LEDGER NAME="${keyName}" ACTION="${action}">`,
        `<NAME.LIST>`,
        `<NAME>${escapeXml(ledger.name)}</NAME>`,
        `</NAME.LIST>`,
      ];
      if (ledger.parent) parts.push(`<PARENT>${escapeXml(ledger.parent)}</PARENT>`);
      if (ledger.openingBalance !== undefined) parts.push(`<OPENINGBALANCE>${ledger.openingBalance}</OPENINGBALANCE>`);
      if (ledger.isBillWise !== undefined) parts.push(`<ISBILLWISEON>${ledger.isBillWise ? "Yes" : "No"}</ISBILLWISEON>`);
      if (ledger.billCreditPeriodDays !== undefined) {
        parts.push(`<BILLCREDITPERIOD>${ledger.billCreditPeriodDays} Days</BILLCREDITPERIOD>`);
      }
      if (ledger.mailingName || ledger.country || ledger.state || ledger.pincode || ledger.address?.length) {
        const from = isoToTallyCompact(ledger.mailingApplicableFrom || "2000-04-01");
        parts.push(`<LEDMAILINGDETAILS.LIST>`);
        parts.push(`<APPLICABLEFROM>${from}</APPLICABLEFROM>`);
        if (ledger.mailingName) parts.push(`<MAILINGNAME>${escapeXml(ledger.mailingName)}</MAILINGNAME>`);
        if (ledger.country) parts.push(`<COUNTRY>${escapeXml(ledger.country)}</COUNTRY>`);
        if (ledger.state) parts.push(`<STATE>${escapeXml(ledger.state)}</STATE>`);
        if (ledger.pincode) parts.push(`<PINCODE>${escapeXml(ledger.pincode)}</PINCODE>`);
        if (ledger.address?.length) {
          parts.push(`<ADDRESS.LIST>`);
          for (const line of ledger.address) parts.push(`<ADDRESS>${escapeXml(line)}</ADDRESS>`);
          parts.push(`</ADDRESS.LIST>`);
        }
        parts.push(`</LEDMAILINGDETAILS.LIST>`);
      }
      if (ledger.gstin || ledger.gstRegistrationType || ledger.placeOfSupply) {
        const from = isoToTallyCompact(ledger.gstApplicableFrom || ledger.mailingApplicableFrom || "2017-07-01");
        parts.push(`<LEDGSTREGDETAILS.LIST>`);
        parts.push(`<APPLICABLEFROM>${from}</APPLICABLEFROM>`);
        if (ledger.gstRegistrationType) {
          parts.push(`<GSTREGISTRATIONTYPE>${escapeXml(ledger.gstRegistrationType)}</GSTREGISTRATIONTYPE>`);
        }
        if (ledger.placeOfSupply) parts.push(`<PLACEOFSUPPLY>${escapeXml(ledger.placeOfSupply)}</PLACEOFSUPPLY>`);
        if (ledger.gstin) parts.push(`<GSTIN>${escapeXml(ledger.gstin)}</GSTIN>`);
        parts.push(`</LEDGSTREGDETAILS.LIST>`);
      }
      parts.push(`</LEDGER>`);
      return `<TALLYMESSAGE>${parts.join("")}</TALLYMESSAGE>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="utf-16"?>
<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>All Masters</REPORTNAME>
        ${companyBlock(company)}
      </REQUESTDESC>
      <REQUESTDATA>
        ${messages}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
}

export interface GroupWriteInput {
  name: string;
  currentName?: string;
  parent?: string;
}

export interface StockItemWriteInput {
  name: string;
  currentName?: string;
  parent?: string;
  baseUnits?: string;
  openingBalance?: number;
  openingValue?: number;
  openingRate?: number;
}

export function groupImportXml(action: "Create" | "Alter", groups: GroupWriteInput[], company?: string): string {
  const messages = groups
    .map((group) => {
      const key = escapeXml(group.currentName?.trim() || group.name);
      const parts = [
        `<GROUP NAME="${key}" ACTION="${action}">`,
        `<NAME.LIST><NAME>${escapeXml(group.name)}</NAME></NAME.LIST>`,
      ];
      if (group.parent) parts.push(`<PARENT>${escapeXml(group.parent)}</PARENT>`);
      parts.push(`</GROUP>`);
      return `<TALLYMESSAGE>${parts.join("")}</TALLYMESSAGE>`;
    })
    .join("");
  return masterEnvelope(messages, company);
}

export function stockItemImportXml(action: "Create" | "Alter", items: StockItemWriteInput[], company?: string): string {
  const messages = items
    .map((item) => {
      const key = escapeXml(item.currentName?.trim() || item.name);
      const parts = [
        `<STOCKITEM NAME="${key}" ACTION="${action}">`,
        `<NAME.LIST><NAME>${escapeXml(item.name)}</NAME></NAME.LIST>`,
      ];
      if (item.parent) parts.push(`<PARENT>${escapeXml(item.parent)}</PARENT>`);
      if (item.baseUnits) parts.push(`<BASEUNITS>${escapeXml(item.baseUnits)}</BASEUNITS>`);
      if (item.openingBalance !== undefined) parts.push(`<OPENINGBALANCE>${item.openingBalance}</OPENINGBALANCE>`);
      if (item.openingValue !== undefined) parts.push(`<OPENINGVALUE>${item.openingValue}</OPENINGVALUE>`);
      if (item.openingRate !== undefined) parts.push(`<OPENINGRATE>${item.openingRate}</OPENINGRATE>`);
      parts.push(`</STOCKITEM>`);
      return `<TALLYMESSAGE>${parts.join("")}</TALLYMESSAGE>`;
    })
    .join("");
  return masterEnvelope(messages, company);
}

function masterEnvelope(messages: string, company?: string): string {
  return `<?xml version="1.0" encoding="utf-16"?>
<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>All Masters</REPORTNAME>
        ${companyBlock(company)}
      </REQUESTDESC>
      <REQUESTDATA>
        ${messages}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
}

export const DELETABLE_MASTER_TAGS = {
  group: "GROUP",
  ledger: "LEDGER",
  vouchertype: "VOUCHERTYPE",
  unit: "UNIT",
  godown: "GODOWN",
  stockgroup: "STOCKGROUP",
  stockitem: "STOCKITEM",
  costcategory: "COSTCATEGORY",
  costcentre: "COSTCENTRE",
  currency: "CURRENCY",
  attendancetype: "ATTENDANCETYPE",
} as const;

export type DeletableMaster = keyof typeof DELETABLE_MASTER_TAGS;

export function deleteMastersXml(collection: DeletableMaster, names: string[], company?: string): string {
  const tag = DELETABLE_MASTER_TAGS[collection];
  const messages = names
    .map((name) => {
      const safe = escapeXml(name);
      return `<TALLYMESSAGE><${tag} NAME="${safe}" ACTION="Delete"><NAME>${safe}</NAME></${tag}></TALLYMESSAGE>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="utf-16"?>
<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>All Masters</REPORTNAME>
        ${companyBlock(company)}
      </REQUESTDESC>
      <REQUESTDATA>
        ${messages}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
}

export interface BankAllocationInput {
  amount: number;
  transactionType: string;
  instrumentDate?: string;
  instrumentNumber?: string;
  bankName?: string;
  virtualPaymentAddress?: string;
}

export interface CostCentreAllocationInput {
  costCentre: string;
  amount: number;
  category?: string;
}

export interface AccountingLineInput {
  ledgerName: string;
  /** Negative = debit, positive = credit. */
  amount: number;
  isPartyLedger?: boolean;
  bankAllocations?: BankAllocationInput[];
  costCentreAllocations?: CostCentreAllocationInput[];
}

export interface InventoryLineInput {
  stockItemName: string;
  quantity: number;
  rate?: number;
  /** Defaults to quantity × rate when rate is set. */
  amount?: number;
  /** Unit symbol as in Tally, for example nos. Defaults to nos. */
  unit?: string;
  godown?: string;
  /** Due date for Sales/Purchase Order lines (YYYY-MM-DD). Defaults to voucher date. */
  orderDueDate?: string;
  /** Sales / Purchase ledger — required for Sales/Purchase/Credit Note/Debit Note invoices. */
  accountingLedgerName?: string;
}

export interface StockTransferInput {
  stockItemName: string;
  quantity: number;
  rate?: number;
  unit?: string;
  fromGodown?: string;
  toGodown: string;
}

export interface VoucherGstInput {
  ratePercent: number;
  taxType: "cgst_sgst" | "igst";
  cgstLedger?: string;
  sgstLedger?: string;
  igstLedger?: string;
}

export type VoucherKind = "accounting" | "invoice" | "order" | "inventory_note" | "stock_journal" | "physical_stock";

export interface VoucherWriteInput {
  date: string;
  voucherType: string;
  voucherNumber?: string;
  reference?: string;
  narration?: string;
  isOptional?: boolean;
  /** Party / customer / supplier ledger for invoices, orders, and inventory notes. */
  partyLedgerName?: string;
  /** Order date for Sales/Purchase Order (YYYY-MM-DD). Defaults to voucher date. */
  orderDate?: string;
  inventoryEntries?: InventoryLineInput[];
  /** Stock Journal godown-to-godown transfers. */
  stockTransfers?: StockTransferInput[];
  /** Auto-build CGST+SGST or IGST lines from inventory taxable total (invoice kinds). */
  gst?: VoucherGstInput;
  accountingEntry?: AccountingLineInput[];
}

/** Classify a Tally voucher type into the XML shape this server knows how to build. */
export function classifyVoucher(voucherType: string): VoucherKind {
  const type = voucherType.trim().toLowerCase();
  if (/sales order|purchase order/.test(type)) return "order";
  if (/delivery note|receipt note|rejections in|rejections out/.test(type)) return "inventory_note";
  if (/stock journal/.test(type)) return "stock_journal";
  if (/physical stock/.test(type)) return "physical_stock";
  if (/^(sales|purchase)$|credit note|debit note/.test(type)) return "invoice";
  return "accounting";
}

export interface VoucherDeleteByIdInput {
  date: string;
  voucherType: string;
  voucherNumber?: string;
  masterId?: string;
  remoteId?: string;
}

export function voucherImportXml(action: "Create" | "Alter" | "Delete", vouchers: VoucherWriteInput[], company?: string): string {
  const messages = vouchers.map((voucher) => buildOneVoucherXml(action, voucher)).join("");
  return `<?xml version="1.0" encoding="utf-16"?>
<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>Vouchers</REPORTNAME>
        ${companyBlock(company)}
      </REQUESTDESC>
      <REQUESTDATA>
        ${messages}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
}

function buildOneVoucherXml(action: "Create" | "Alter" | "Delete", voucher: VoucherWriteInput): string {
  let kind = classifyVoucher(voucher.voucherType);
  // Ledger-only Sales/Purchase/Credit Note/Debit Note uses the accounting XML shape.
  if (kind === "invoice" && !(voucher.inventoryEntries?.length)) kind = "accounting";
  const type = escapeXml(voucher.voucherType);
  const date = isoToTallyCompact(voucher.date);
  const numberAttr =
    action === "Alter" && voucher.voucherNumber
      ? ` DATE="${date}" TAGNAME="Voucher Number" TAGVALUE="${escapeXml(voucher.voucherNumber)}"`
      : "";
  const objView =
    kind === "invoice" || kind === "order" || kind === "inventory_note"
      ? "Invoice Voucher View"
      : kind === "stock_journal" || kind === "physical_stock"
        ? "Inventory Voucher View"
        : "Accounting Voucher View";

  const parts = [
    `<VOUCHER VCHTYPE="${type}" ACTION="${action}" OBJVIEW="${objView}"${numberAttr}>`,
    `<VOUCHERTYPENAME>${type}</VOUCHERTYPENAME>`,
    `<DATE>${date}</DATE>`,
  ];
  if (voucher.partyLedgerName) {
    parts.push(`<PARTYLEDGERNAME>${escapeXml(voucher.partyLedgerName)}</PARTYLEDGERNAME>`);
    parts.push(`<BASICBASEPARTYNAME>${escapeXml(voucher.partyLedgerName)}</BASICBASEPARTYNAME>`);
  }
  if (kind === "order") {
    parts.push(`<BASICORDERDATE>${isoToTallyCompact(voucher.orderDate || voucher.date)}</BASICORDERDATE>`);
  }
  if (voucher.narration) parts.push(`<NARRATION>${escapeXml(voucher.narration)}</NARRATION>`);
  if (voucher.voucherNumber) parts.push(`<VOUCHERNUMBER>${escapeXml(voucher.voucherNumber)}</VOUCHERNUMBER>`);
  if (voucher.reference || (kind === "order" && voucher.voucherNumber)) {
    parts.push(`<REFERENCE>${escapeXml(voucher.reference || voucher.voucherNumber || "")}</REFERENCE>`);
  }
  if (voucher.isOptional) parts.push(`<ISOPTIONAL>Yes</ISOPTIONAL>`);

  if (kind === "invoice" || kind === "order" || kind === "inventory_note") {
    if (kind === "invoice" || kind === "order") {
      parts.push(`<PERSISTEDVIEW>Invoice Voucher View</PERSISTEDVIEW>`);
      parts.push(`<ISINVOICE>Yes</ISINVOICE>`);
    } else {
      parts.push(`<PERSISTEDVIEW>Invoice Voucher View</PERSISTEDVIEW>`);
    }
    const stockOut = inventoryDirection(voucher.voucherType) === "out";
    for (const item of voucher.inventoryEntries ?? []) {
      parts.push(
        inventoryEntryXml({
          item,
          stockOut,
          withAccounting: kind === "invoice",
          withOrderDue: kind === "order",
          voucherDate: voucher.date,
          listTag: "ALLINVENTORYENTRIES.LIST",
        }),
      );
    }
  }

  if (kind === "stock_journal") {
    for (const transfer of voucher.stockTransfers ?? []) {
      parts.push(stockTransferOutXml(transfer));
    }
  }

  if (kind === "physical_stock") {
    for (const item of voucher.inventoryEntries ?? []) {
      parts.push(
        inventoryEntryXml({
          item,
          stockOut: false,
          withAccounting: false,
          withOrderDue: false,
          voucherDate: voucher.date,
          listTag: "INVENTORYENTRIES.LIST",
          forceDeemedPositive: true,
        }),
      );
    }
  }

  const useInvoiceLedgers = kind === "invoice";
  const ledgerTag = useInvoiceLedgers ? "LEDGERENTRIES.LIST" : "ALLLEDGERENTRIES.LIST";
  if (kind === "invoice" || kind === "accounting") {
    for (const line of voucher.accountingEntry ?? []) {
      parts.push(`<${ledgerTag}>`);
      parts.push(`<LEDGERNAME>${escapeXml(line.ledgerName)}</LEDGERNAME>`);
      parts.push(`<ISDEEMEDPOSITIVE>${line.amount < 0 ? "Yes" : "No"}</ISDEEMEDPOSITIVE>`);
      parts.push(`<AMOUNT>${round2(line.amount).toFixed(2)}</AMOUNT>`);
      if (line.isPartyLedger || (voucher.partyLedgerName && line.ledgerName === voucher.partyLedgerName)) {
        parts.push(`<ISPARTYLEDGER>Yes</ISPARTYLEDGER>`);
      }
      for (const bank of line.bankAllocations ?? []) {
        parts.push(`<BANKALLOCATIONS.LIST>`);
        parts.push(`<INSTRUMENTDATE>${isoToTallyCompact(bank.instrumentDate || voucher.date)}</INSTRUMENTDATE>`);
        parts.push(`<TRANSACTIONTYPE>${escapeXml(bank.transactionType)}</TRANSACTIONTYPE>`);
        if (bank.transactionType === "UPI" && bank.virtualPaymentAddress) {
          parts.push(`<VIRTUALPAYMENTADDRESS>${escapeXml(bank.virtualPaymentAddress)}</VIRTUALPAYMENTADDRESS>`);
        }
        if (bank.instrumentNumber) parts.push(`<INSTRUMENTNUMBER>${escapeXml(bank.instrumentNumber)}</INSTRUMENTNUMBER>`);
        if (bank.bankName) parts.push(`<BANKNAME>${escapeXml(bank.bankName)}</BANKNAME>`);
        parts.push(`<AMOUNT>${round2(bank.amount).toFixed(2)}</AMOUNT>`);
        parts.push(`</BANKALLOCATIONS.LIST>`);
      }
      for (const centre of line.costCentreAllocations ?? []) {
        parts.push(`<CATEGORYALLOCATIONS.LIST>`);
        parts.push(`<CATEGORY>${escapeXml(centre.category?.trim() || "Primary Cost Category")}</CATEGORY>`);
        parts.push(`<COSTCENTREALLOCATIONS.LIST>`);
        parts.push(`<NAME>${escapeXml(centre.costCentre)}</NAME>`);
        parts.push(`<AMOUNT>${round2(centre.amount).toFixed(2)}</AMOUNT>`);
        parts.push(`</COSTCENTREALLOCATIONS.LIST>`);
        parts.push(`</CATEGORYALLOCATIONS.LIST>`);
      }
      parts.push(`</${ledgerTag}>`);
    }
  }

  parts.push(`</VOUCHER>`);
  return `<TALLYMESSAGE>${parts.join("")}</TALLYMESSAGE>`;
}

function inventoryEntryXml(options: {
  item: InventoryLineInput;
  stockOut: boolean;
  withAccounting: boolean;
  withOrderDue: boolean;
  voucherDate: string;
  listTag: string;
  forceDeemedPositive?: boolean;
}): string {
  const { item, stockOut, withAccounting, withOrderDue, voucherDate, listTag } = options;
  const unit = (item.unit?.trim() || "nos").trim();
  const rate = item.rate ?? 0;
  const amount = round2(item.amount ?? item.quantity * rate);
  const deemedPositive = options.forceDeemedPositive ? true : !stockOut;
  const signedInventoryAmount = deemedPositive ? -Math.abs(amount) : Math.abs(amount);
  const amountText = signedInventoryAmount.toFixed(2);
  const qtyText = ` ${formatQty(item.quantity)} ${escapeXml(unit)}`;
  const rateText = `${Number(rate).toFixed(2)}/${escapeXml(unit)}`;
  const godown = (item.godown?.trim() || "Main Location").trim();
  const chunks = [
    `<${listTag}>`,
    `<STOCKITEMNAME>${escapeXml(item.stockItemName)}</STOCKITEMNAME>`,
    `<ISDEEMEDPOSITIVE>${deemedPositive ? "Yes" : "No"}</ISDEEMEDPOSITIVE>`,
    `<RATE>${rateText}</RATE>`,
    `<AMOUNT>${amountText}</AMOUNT>`,
    `<ACTUALQTY>${qtyText}</ACTUALQTY>`,
    `<BILLEDQTY>${qtyText}</BILLEDQTY>`,
    `<BATCHALLOCATIONS.LIST>`,
    `<GODOWNNAME>${escapeXml(godown)}</GODOWNNAME>`,
  ];
  if (withOrderDue) {
    chunks.push(`<ORDERDUEDATE>${isoToTallyCompact(item.orderDueDate || voucherDate)}</ORDERDUEDATE>`);
  }
  chunks.push(`<AMOUNT>${amountText}</AMOUNT>`, `<ACTUALQTY>${qtyText}</ACTUALQTY>`, `<BILLEDQTY>${qtyText}</BILLEDQTY>`, `</BATCHALLOCATIONS.LIST>`);
  if (withAccounting && item.accountingLedgerName) {
    chunks.push(
      `<ACCOUNTINGALLOCATIONS.LIST>`,
      `<LEDGERNAME>${escapeXml(item.accountingLedgerName)}</LEDGERNAME>`,
      `<ISDEEMEDPOSITIVE>${signedInventoryAmount < 0 ? "Yes" : "No"}</ISDEEMEDPOSITIVE>`,
      `<AMOUNT>${amountText}</AMOUNT>`,
      `</ACCOUNTINGALLOCATIONS.LIST>`,
    );
  }
  chunks.push(`</${listTag}>`);
  return chunks.join("");
}

function stockTransferOutXml(transfer: StockTransferInput): string {
  const unit = (transfer.unit?.trim() || "nos").trim();
  const rate = transfer.rate ?? 0;
  const amount = round2(Math.abs(transfer.quantity * rate) || Math.abs(transfer.quantity));
  const amountText = amount.toFixed(2);
  const qtyText = ` ${formatQty(transfer.quantity)} ${escapeXml(unit)}`;
  const fromGodown = (transfer.fromGodown?.trim() || "Main Location").trim();
  const toGodown = transfer.toGodown.trim();
  return [
    `<INVENTORYENTRIESOUT.LIST>`,
    `<STOCKITEMNAME>${escapeXml(transfer.stockItemName)}</STOCKITEMNAME>`,
    `<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>`,
    `<RATE>${Number(rate).toFixed(2)}/${escapeXml(unit)}</RATE>`,
    `<AMOUNT>${amountText}</AMOUNT>`,
    `<ACTUALQTY>${qtyText}</ACTUALQTY>`,
    `<BILLEDQTY>${qtyText}</BILLEDQTY>`,
    `<BATCHALLOCATIONS.LIST>`,
    `<GODOWNNAME>${escapeXml(fromGodown)}</GODOWNNAME>`,
    `<DESTINATIONGODOWNNAME>${escapeXml(toGodown)}</DESTINATIONGODOWNNAME>`,
    `<AMOUNT>${amountText}</AMOUNT>`,
    `<ACTUALQTY>${qtyText}</ACTUALQTY>`,
    `<BILLEDQTY>${qtyText}</BILLEDQTY>`,
    `</BATCHALLOCATIONS.LIST>`,
    `</INVENTORYENTRIESOUT.LIST>`,
  ].join("");
}

/** Purchase / Receipt Note / Credit Note / Rejections In increase stock; Sales-side types reduce it. */
export function inventoryDirection(voucherType: string): "out" | "in" {
  const type = voucherType.trim().toLowerCase();
  if (/purchase|receipt note|credit note|rejections in/.test(type)) return "in";
  return "out";
}

function formatQty(quantity: number): string {
  return Number(quantity).toFixed(3);
}

/**
 * Delete vouchers the way Tally accepts: DATE + VCHTYPE + TAGNAME="Voucher Number".
 * REMOTEID-only deletes return "Voucher does not exist!" on this TallyPrime build.
 */
export function voucherDeleteXml(vouchers: VoucherDeleteByIdInput[], company?: string): string {
  const messages = vouchers
    .map((voucher) => {
      const type = escapeXml(voucher.voucherType);
      const date = isoToTallyCompact(voucher.date);
      if (!voucher.voucherNumber?.trim()) {
        throw new Error("Voucher delete needs voucherNumber together with date and voucherType.");
      }
      const number = escapeXml(voucher.voucherNumber.trim());
      return `<TALLYMESSAGE><VOUCHER DATE="${date}" VCHTYPE="${type}" TAGNAME="Voucher Number" TAGVALUE="${number}" ACTION="Delete"></VOUCHER></TALLYMESSAGE>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="utf-16"?>
<ENVELOPE>
  <HEADER>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>Vouchers</REPORTNAME>
        ${companyBlock(company)}
      </REQUESTDESC>
      <REQUESTDATA>
        ${messages}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export { isoToTallyCompact };

import { postTallyXml } from "./client.js";
import { collectElements, collectTexts, hasTag, parseTallyXml, readField } from "./parse.js";
import { parseTallyAmount } from "./values.js";
import { collectionXml } from "./xml.js";

export const MASTER_COLLECTIONS = {
  group: { type: "Group", tag: "GROUP", label: "account groups" },
  vouchertype: { type: "VoucherType", tag: "VOUCHERTYPE", label: "voucher types" },
  unit: { type: "Unit", tag: "UNIT", label: "units" },
  godown: { type: "Godown", tag: "GODOWN", label: "godowns" },
  stockgroup: { type: "StockGroup", tag: "STOCKGROUP", label: "stock groups" },
  stockitem: { type: "StockItem", tag: "STOCKITEM", label: "stock items" },
  costcategory: { type: "CostCategory", tag: "COSTCATEGORY", label: "cost categories" },
  costcentre: { type: "CostCentre", tag: "COSTCENTRE", label: "cost centres" },
  currency: { type: "Currency", tag: "CURRENCY", label: "currencies" },
  attendancetype: { type: "AttendanceType", tag: "ATTENDANCETYPE", label: "attendance types" },
} as const;

export type MasterCollection = keyof typeof MASTER_COLLECTIONS;

export interface MasterRecord {
  name: string;
  parent: string | null;
}

export interface LedgerRecord {
  name: string;
  parent: string | null;
  openingBalance: number | null;
  closingBalance: number | null;
  billWise: boolean | null;
}

export interface LedgerMailingDetails {
  applicableFrom: string | null;
  mailingName: string | null;
  address: string[];
  country: string | null;
  state: string | null;
  pincode: string | null;
}

export interface LedgerGstDetails {
  applicableFrom: string | null;
  gstRegistrationType: string | null;
  placeOfSupply: string | null;
  gstin: string | null;
  state: string | null;
}

export interface LedgerDetails extends LedgerRecord {
  aliases: string[];
  mailingName: string | null;
  address: string[];
  country: string | null;
  state: string | null;
  pincode: string | null;
  phone: string | null;
  mobile: string | null;
  fax: string | null;
  contact: string | null;
  email: string | null;
  billCreditPeriod: string | null;
  incomeTaxNumber: string | null;
  mailing: LedgerMailingDetails | null;
  gst: LedgerGstDetails | null;
}

const LEDGER_DETAIL_FETCH = [
  "Name",
  "Parent",
  "OpeningBalance",
  "ClosingBalance",
  "IsBillWiseOn",
  "BillCreditPeriod",
  "MailingName",
  "Address",
  "CountryName",
  "Pincode",
  "LedgerPhone",
  "LedgerMobile",
  "LedgerFax",
  "LedgerContact",
  "Email",
  "IncomeTaxNumber",
  "LedMailingDetails",
  "LedGSTRegDetails",
] as const;

export interface ListQuery {
  company?: string;
  nameContains?: string;
  limit?: number;
}

const DEFAULT_LIMIT = 1000;
const MAX_LIMIT = 10000;

export function applyListWindow<T extends { name: string }>(
  records: T[],
  query: Pick<ListQuery, "nameContains" | "limit">,
): { rows: T[]; total: number; truncated: boolean } {
  const needle = query.nameContains?.trim().toLowerCase();
  const filtered = needle ? records.filter((record) => record.name.toLowerCase().includes(needle)) : records;
  const limit = query.limit ?? DEFAULT_LIMIT;
  return {
    rows: filtered.slice(0, limit),
    total: filtered.length,
    truncated: filtered.length > limit,
  };
}

export function clampLimit(limit: number | undefined): number | undefined {
  if (limit === undefined) return undefined;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new Error(`limit must be a whole number from 1 to ${MAX_LIMIT}.`);
  }
  return limit;
}

export function parseMasters(xml: string, tag: string): MasterRecord[] {
  const parsed = parseTallyXml(xml);
  const nodes = collectElements(parsed, tag);
  const source = nodes.length > 0 ? nodes : namedCollectionChildren(parsed);
  const masters: MasterRecord[] = [];
  for (const node of source) {
    const name = readField(node, "NAME");
    if (!name) continue;
    masters.push({ name, parent: readField(node, "PARENT") ?? null });
  }
  masters.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
  return masters;
}

function amountField(node: Record<string, unknown>, tag: string): number | null {
  if (!hasTag(node, tag)) return null;
  return parseTallyAmount(readField(node, tag) ?? "");
}

export function parseLedgers(xml: string): LedgerRecord[] {
  const nodes = collectElements(parseTallyXml(xml), "LEDGER");
  const ledgers: LedgerRecord[] = [];
  for (const node of nodes) {
    const basic = parseLedgerBasic(node);
    if (basic) ledgers.push(basic);
  }
  ledgers.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
  return ledgers;
}

function parseLedgerBasic(node: Record<string, unknown>): LedgerRecord | null {
  const name = readField(node, "NAME");
  if (!name) return null;
  const billWise = readField(node, "ISBILLWISEON");
  return {
    name,
    parent: readField(node, "PARENT") ?? null,
    openingBalance: amountField(node, "OPENINGBALANCE"),
    closingBalance: amountField(node, "CLOSINGBALANCE"),
    billWise: billWise === undefined ? null : /^yes$/i.test(billWise),
  };
}

export function parseLedgerDetails(xml: string): LedgerDetails[] {
  const nodes = collectElements(parseTallyXml(xml), "LEDGER");
  const ledgers: LedgerDetails[] = [];
  for (const node of nodes) {
    const basic = parseLedgerBasic(node);
    if (!basic) continue;

    const mailingBlocks = collectElements(node, "LEDMAILINGDETAILS.LIST");
    const mailingNode = mailingBlocks[0];
    const gstBlocks = collectElements(node, "LEDGSTREGDETAILS.LIST");
    const gstNode = gstBlocks[0];

    const mailingAddress = mailingNode ? collectTexts(mailingNode, "ADDRESS") : [];
    const topAddress = collectTexts(node, "ADDRESS").filter(
      (line) => !mailingAddress.includes(line) || mailingAddress.length === 0,
    );
    // Prefer structured mailing block address; fall back to top-level ADDRESS.LIST.
    const address = mailingAddress.length ? mailingAddress : topAddress;

    const aliases = collectTexts(node, "NAME").filter((alias) => alias.toLowerCase() !== basic.name.toLowerCase());

    ledgers.push({
      ...basic,
      aliases,
      mailingName: readField(mailingNode ?? node, "MAILINGNAME") ?? readField(node, "MAILINGNAME") ?? null,
      address,
      country: readField(mailingNode ?? {}, "COUNTRY") ?? readField(node, "COUNTRYNAME") ?? null,
      state: readField(mailingNode ?? {}, "STATE") ?? readField(gstNode ?? {}, "STATE") ?? null,
      pincode: readField(mailingNode ?? {}, "PINCODE") ?? readField(node, "PINCODE") ?? null,
      phone: readField(node, "LEDGERPHONE") ?? null,
      mobile: readField(node, "LEDGERMOBILE") ?? null,
      fax: readField(node, "LEDGERFAX") ?? null,
      contact: readField(node, "LEDGERCONTACT") ?? null,
      email: readField(node, "EMAIL") ?? null,
      billCreditPeriod: readField(node, "BILLCREDITPERIOD") ?? null,
      incomeTaxNumber: readField(node, "INCOMETAXNUMBER") ?? null,
      mailing: mailingNode
        ? {
            applicableFrom: readField(mailingNode, "APPLICABLEFROM") ?? null,
            mailingName: readField(mailingNode, "MAILINGNAME") ?? null,
            address: mailingAddress,
            country: readField(mailingNode, "COUNTRY") ?? null,
            state: readField(mailingNode, "STATE") ?? null,
            pincode: readField(mailingNode, "PINCODE") ?? null,
          }
        : null,
      gst: gstNode
        ? {
            applicableFrom: readField(gstNode, "APPLICABLEFROM") ?? null,
            gstRegistrationType: readField(gstNode, "GSTREGISTRATIONTYPE") ?? null,
            placeOfSupply: readField(gstNode, "PLACEOFSUPPLY") ?? null,
            gstin: readField(gstNode, "GSTIN") ?? null,
            state: readField(gstNode, "STATE") ?? null,
          }
        : null,
    });
  }
  ledgers.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
  return ledgers;
}

export async function listMasters(collection: MasterCollection, query: ListQuery = {}): Promise<MasterRecord[]> {
  const definition = MASTER_COLLECTIONS[collection];
  const xml = await postTallyXml(
    collectionXml({
      id: `MCP ${definition.type}`,
      type: definition.type,
      fetch: ["Name", "Parent"],
      company: query.company,
    }),
  );
  return parseMasters(xml, definition.tag);
}

export async function listLedgers(query: ListQuery = {}): Promise<LedgerRecord[]> {
  const xml = await postTallyXml(
    collectionXml({
      id: "MCP Ledgers",
      type: "Ledger",
      fetch: ["Name", "Parent", "OpeningBalance", "ClosingBalance", "IsBillWiseOn"],
      company: query.company,
    }),
  );
  return parseLedgers(xml);
}

/** Full mailing / GST / contact details for one ledger (or every ledger when name is omitted). */
export async function getLedgerDetails(query: {
  company?: string;
  name?: string;
}): Promise<LedgerDetails[]> {
  const xml = await postTallyXml(
    collectionXml({
      id: "MCP Ledger Details",
      type: "Ledger",
      fetch: [...LEDGER_DETAIL_FETCH],
      company: query.company,
    }),
  );
  const all = parseLedgerDetails(xml);
  const needle = query.name?.trim().toLowerCase();
  if (!needle) return all;
  return all.filter(
    (ledger) =>
      ledger.name.toLowerCase() === needle ||
      ledger.aliases.some((alias) => alias.toLowerCase() === needle) ||
      ledger.name.toLowerCase().includes(needle),
  );
}

export async function getLedger(name: string, company?: string): Promise<LedgerDetails> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Ledger name is required.");
  const matches = await getLedgerDetails({ company, name: trimmed });
  const exact =
    matches.find((ledger) => ledger.name.toLowerCase() === trimmed.toLowerCase()) ??
    matches.find((ledger) => ledger.aliases.some((alias) => alias.toLowerCase() === trimmed.toLowerCase()));
  if (exact) return exact;
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new Error(
      `Several ledgers match "${trimmed}": ${matches
        .slice(0, 8)
        .map((ledger) => ledger.name)
        .join(", ")}. Use the exact name.`,
    );
  }
  throw new Error(`Ledger "${trimmed}" was not found. Use list_ledgers to check the name.`);
}

/** Names and groups only. A dated balance request on this collection stalls Tally, so period figures come from the Trial Balance report. */
export async function listLedgerNames(company?: string): Promise<LedgerRecord[]> {
  const xml = await postTallyXml(
    collectionXml({
      id: "MCP Ledger Names",
      type: "Ledger",
      fetch: ["Name", "Parent"],
      company,
    }),
  );
  return parseLedgers(xml);
}

function namedCollectionChildren(parsed: unknown): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const collection of collectElements(parsed, "COLLECTION")) {
    for (const [key, value] of Object.entries(collection)) {
      if (key.startsWith("@_") || key === "#text") continue;
      const items = Array.isArray(value) ? value : [value];
      for (const item of items) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        if (readField(item as Record<string, unknown>, "NAME")) rows.push(item as Record<string, unknown>);
      }
    }
  }
  return rows;
}

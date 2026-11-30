import { postTallyXml } from "./client.js";
import { collectElements, findTaggedText, parseTallyXml, readField } from "./parse.js";
import { clampReportPeriod } from "./period.js";
import {
  balanceSide,
  escapeXml,
  fromTallyDate,
  parseTallyAmount,
  parseTallyMagnitude,
  roundMoney,
  signedBalance,
  toTallyDate,
} from "./values.js";
import { collectionXml } from "./xml.js";

export type BuiltInReportId =
  | "Balance Sheet"
  | "Profit and Loss"
  | "Stock Summary"
  | "Bills Receivable"
  | "Bills Payable";

/** Map friendly tool names to the Export ID Tally accepts. */
export function tallyReportId(report: BuiltInReportId): string {
  return report;
}

export interface ReportRow {
  name: string;
  openingBalance?: number;
  debit?: number;
  credit?: number;
  closingBalance?: number;
  quantity?: number | null;
  extra?: Record<string, string | number | null>;
}

export interface ReportResult {
  report: string;
  company: string | null;
  fromDate: string;
  toDate: string;
  signConvention: string;
  rowCount: number;
  warning?: string;
  rows: ReportRow[];
}

const SIGN =
  "Signed balances: negative = debit, positive = credit. Debit/credit columns are positive period totals when present.";

function reportXml(
  id: string,
  options: { company?: string; fromDate: string; toDate: string; ledgerName?: string; extra?: string },
): string {
  const lines = [
    "<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>",
    options.company ? `<SVCURRENTCOMPANY>${escapeXml(options.company)}</SVCURRENTCOMPANY>` : "",
    `<SVFROMDATE>${escapeXml(toTallyDate(options.fromDate))}</SVFROMDATE>`,
    `<SVTODATE>${escapeXml(toTallyDate(options.toDate))}</SVTODATE>`,
    "<EXPLODEFLAG>Yes</EXPLODEFLAG>",
    "<EXPLODEALLLEVELS>Yes</EXPLODEALLLEVELS>",
    options.ledgerName ? `<LEDGERNAME>${escapeXml(options.ledgerName)}</LEDGERNAME>` : "",
    options.extra ?? "",
  ]
    .filter(Boolean)
    .join("");

  return `<?xml version="1.0" encoding="utf-16"?>
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Data</TYPE>
    <ID>${escapeXml(id)}</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>${lines}</STATICVARIABLES>
    </DESC>
  </BODY>
</ENVELOPE>`;
}

/** Parse Trial Balance–style DSPACCNAME / DSPACCINFO reports. */
export function parseDspAccountReport(xml: string): ReportRow[] {
  const parsed = parseTallyXml(xml);
  const names = collectElements(parsed, "DSPACCNAME");
  const infos = collectElements(parsed, "DSPACCINFO");
  if (names.length && names.length === infos.length) {
    return pairRows(names, infos, ["DSPDISPNAME", "DSPACCNAME"]);
  }
  return flattenNamedAmounts(parsed);
}

/** Balance Sheet: BSNAME + BSAMT (BSSUBAMT / BSMAINAMT). */
export function parseBalanceSheetReport(xml: string): ReportRow[] {
  const parsed = parseTallyXml(xml);
  const names = collectElements(parsed, "BSNAME");
  const amounts = collectElements(parsed, "BSAMT");
  if (!names.length) return parseDspAccountReport(xml);
  if (names.length !== amounts.length) {
    throw new Error(`Balance Sheet returned ${names.length} names and ${amounts.length} amount blocks.`);
  }
  const rows: ReportRow[] = [];
  for (let index = 0; index < names.length; index += 1) {
    const name = findTaggedText(names[index], "DSPDISPNAME")?.trim();
    const amountNode = amounts[index];
    if (!name || !amountNode) continue;
    const main = findTaggedText(amountNode, "BSMAINAMT");
    const sub = findTaggedText(amountNode, "BSSUBAMT");
    const raw = (main && main.trim() !== "" ? main : sub) ?? "0";
    rows.push({ name, closingBalance: parseTallyAmount(raw) });
  }
  return rows;
}

/** Profit and Loss: mix of PLAMT/BSAMT blocks after each display name. */
export function parseProfitLossReport(xml: string): ReportRow[] {
  const pairs = pairSequentialNameAmounts(xml, {
    nameTags: ["DSPACCNAME", "BSNAME"],
    amountTags: ["PLAMT", "BSAMT"],
  });
  return pairs.map(({ name, amountNode }) => {
    const main = findTaggedText(amountNode, "BSMAINAMT");
    const sub = findTaggedText(amountNode, "PLSUBAMT") ?? findTaggedText(amountNode, "BSSUBAMT");
    const raw = (main && main.trim() !== "" ? main : sub) ?? "0";
    return { name, closingBalance: parseTallyAmount(raw) };
  });
}

/** Stock Summary: DSPACCNAME followed by DSPSTKINFO (ignore batch duplicate stock blocks). */
export function parseStockSummaryReport(xml: string): ReportRow[] {
  const pairs = pairSequentialNameAmounts(xml, {
    nameTags: ["DSPACCNAME"],
    amountTags: ["DSPSTKINFO"],
    skipAfterNameTags: ["SSBATCHNAME"],
  });
  return pairs.map(({ name, amountNode }) => {
    const qtyText = findTaggedText(amountNode, "DSPCLQTY");
    const rateText = findTaggedText(amountNode, "DSPCLRATE");
    const amountText = findTaggedText(amountNode, "DSPCLAMTA") ?? "0";
    const qtyMatch = qtyText?.match(/-?\d+(?:\.\d+)?/);
    return {
      name,
      closingBalance: parseTallyAmount(amountText),
      quantity: qtyMatch ? Number(qtyMatch[0]) : null,
      extra: {
        qty_text: qtyText ?? null,
        rate: rateText ? parseTallyAmount(rateText) : null,
      },
    };
  });
}

/**
 * Walk the export in document order and pair each name block with the next amount block,
 * skipping batch/godown noise that inserts extra amount blocks.
 */
function pairSequentialNameAmounts(
  xml: string,
  options: { nameTags: string[]; amountTags: string[]; skipAfterNameTags?: string[] },
): Array<{ name: string; amountNode: Record<string, unknown> }> {
  const parsed = parseTallyXml(xml) as Record<string, unknown>;
  const envelope = (parsed.ENVELOPE ?? parsed) as Record<string, unknown>;
  const entries = Object.entries(envelope).filter(([key]) => !key.startsWith("@_") && key !== "#text");
  // fast-xml-parser collapses repeated siblings into arrays; flatten in key order is wrong.
  // Re-parse via regex walk of top-level sibling tags instead.
  const chunks: Array<{ tag: string; body: string }> = [];
  const re = /<(DSPACCNAME|BSNAME|PLAMT|BSAMT|DSPSTKINFO|SSBATCHNAME)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml))) {
    chunks.push({ tag: match[1]!.toUpperCase(), body: match[0] });
  }

  const nameSet = new Set(options.nameTags.map((tag) => tag.toUpperCase()));
  const amountSet = new Set(options.amountTags.map((tag) => tag.toUpperCase()));
  const skipSet = new Set((options.skipAfterNameTags ?? []).map((tag) => tag.toUpperCase()));
  const rows: Array<{ name: string; amountNode: Record<string, unknown> }> = [];
  let pendingName: string | undefined;
  let skipNextAmount = false;

  for (const chunk of chunks) {
    if (skipSet.has(chunk.tag)) {
      skipNextAmount = true;
      continue;
    }
    if (nameSet.has(chunk.tag)) {
      const node = parseTallyXml(chunk.body) as Record<string, unknown>;
      const inner = (node[chunk.tag] as Record<string, unknown>) ?? node;
      pendingName = findTaggedText(inner, "DSPDISPNAME")?.trim() || findTaggedText(inner, "NAME")?.trim();
      skipNextAmount = false;
      continue;
    }
    if (amountSet.has(chunk.tag) && pendingName) {
      if (skipNextAmount) {
        skipNextAmount = false;
        continue;
      }
      const node = parseTallyXml(chunk.body) as Record<string, unknown>;
      const inner = (node[chunk.tag] as Record<string, unknown>) ?? node;
      rows.push({ name: pendingName, amountNode: inner });
      pendingName = undefined;
    }
  }

  // Fallback if regex walk failed.
  if (rows.length === 0 && entries.length) {
    const names = options.nameTags.flatMap((tag) => collectElements(parsed, tag));
    const amounts = options.amountTags.flatMap((tag) => collectElements(parsed, tag));
    const count = Math.min(names.length, amounts.length);
    for (let index = 0; index < count; index += 1) {
      const name = findTaggedText(names[index], "DSPDISPNAME")?.trim();
      if (!name || !amounts[index]) continue;
      rows.push({ name, amountNode: amounts[index]! });
    }
  }
  return rows;
}

function pairRows(
  names: Record<string, unknown>[],
  infos: Record<string, unknown>[],
  nameTags: string[],
): ReportRow[] {
  const rows: ReportRow[] = [];
  for (let index = 0; index < names.length; index += 1) {
    const nameNode = names[index];
    const infoNode = infos[index];
    if (!nameNode || !infoNode) continue;
    let name: string | undefined;
    for (const tag of nameTags) {
      name = findTaggedText(nameNode, tag)?.trim();
      if (name) break;
    }
    if (!name) name = findTaggedText(nameNode, "NAME")?.trim();
    if (!name) continue;
    rows.push({
      name,
      openingBalance: signedBalance(
        findTaggedText(infoNode, "DSPOPAMTA"),
        findTaggedText(infoNode, "DSPOPDRAMTA"),
        findTaggedText(infoNode, "DSPOPCRAMTA"),
      ),
      debit: parseTallyMagnitude(findTaggedText(infoNode, "DSPDRAMTA")),
      credit: parseTallyMagnitude(findTaggedText(infoNode, "DSPCRAMTA")),
      closingBalance: signedBalance(
        findTaggedText(infoNode, "DSPCLAMTA") ?? findTaggedText(infoNode, "BSCLAMTA") ?? findTaggedText(infoNode, "PLCLAMTA"),
        findTaggedText(infoNode, "DSPCLDRAMTA"),
        findTaggedText(infoNode, "DSPCLCRAMTA"),
      ),
    });
  }
  return rows;
}

function flattenNamedAmounts(parsed: unknown): ReportRow[] {
  const rows: ReportRow[] = [];
  for (const node of collectElements(parsed, "STOCKITEM").concat(collectElements(parsed, "LEDGER"))) {
    const name = readField(node, "NAME");
    if (!name) continue;
    const closing = readField(node, "CLOSINGBALANCE") ?? readField(node, "CLOSINGVALUE");
    rows.push({
      name,
      closingBalance: closing === undefined ? undefined : parseTallyAmount(closing),
      quantity: readField(node, "CLOSINGBALANCE") && /[A-Za-z]/.test(readField(node, "CLOSINGBALANCE") ?? "")
        ? null
        : undefined,
    });
  }
  return rows;
}

export async function getBuiltInReport(
  report: BuiltInReportId,
  query: { company?: string; fromDate: string; toDate: string; limit?: number },
): Promise<ReportResult> {
  const period = await clampReportPeriod(query.company, query.fromDate, query.toDate);
  const exportId = tallyReportId(report);
  const xml = await postTallyXml(
    reportXml(exportId, {
      company: query.company,
      fromDate: period.fromDate,
      toDate: period.toDate,
      extra: report === "Stock Summary" ? "<ISITEMWISE>Yes</ISITEMWISE>" : undefined,
    }),
  );
  let rows: ReportRow[];
  if (report === "Balance Sheet") rows = parseBalanceSheetReport(xml);
  else if (report === "Profit and Loss") rows = parseProfitLossReport(xml);
  else if (report === "Stock Summary") {
    rows = parseStockSummaryReport(xml);
    if (rows.length === 0) {
      const stockXml = await postTallyXml(
        collectionXml({
          id: "MCP Stock Summary",
          type: "StockItem",
          fetch: ["Name", "Parent", "ClosingBalance", "ClosingValue"],
          company: query.company,
          fromDate: period.fromDate,
          toDate: period.toDate,
        }),
      );
      rows = parseStockCollection(stockXml);
    }
  } else {
    rows = parseDspAccountReport(xml);
  }
  if (query.limit) rows = rows.slice(0, query.limit);
  return {
    report,
    company: query.company ?? period.companyName ?? null,
    fromDate: period.fromDate,
    toDate: period.toDate,
    signConvention: SIGN,
    rowCount: rows.length,
    ...(period.warning ? { warning: period.warning } : {}),
    rows: rows.map((row) => ({
      ...row,
      ...(row.openingBalance !== undefined ? { openingBalance: roundMoney(row.openingBalance) } : {}),
      ...(row.debit !== undefined ? { debit: roundMoney(row.debit) } : {}),
      ...(row.credit !== undefined ? { credit: roundMoney(row.credit) } : {}),
      ...(row.closingBalance !== undefined ? { closingBalance: roundMoney(row.closingBalance) } : {}),
      extra: {
        ...(row.closingBalance !== undefined ? { closing_side: balanceSide(row.closingBalance) } : {}),
        ...(row.extra ?? {}),
      },
    })),
  };
}

function parseStockCollection(xml: string): ReportRow[] {
  return collectElements(parseTallyXml(xml), "STOCKITEM").map((node) => {
    const name = readField(node, "NAME") ?? "";
    const closingValue = readField(node, "CLOSINGVALUE");
    const closingBalance = readField(node, "CLOSINGBALANCE");
    return {
      name,
      closingBalance: closingValue !== undefined ? parseTallyAmount(closingValue) : undefined,
      quantity: closingBalance ? parseTallyMagnitude(closingBalance.replace(/[^\d.-]+/g, " ").trim().split(/\s+/)[0]) : null,
      extra: {
        parent: readField(node, "PARENT") ?? null,
        closing_qty_text: closingBalance ?? null,
      },
    };
  }).filter((row) => row.name);
}

export interface OutstandingBill {
  date: string | null;
  reference: string | null;
  party: string | null;
  amount: number;
  overdueDays: number | null;
}

export async function getOutstandingBills(query: {
  company?: string;
  toDate: string;
  nature: "receivable" | "payable";
  limit?: number;
}): Promise<{
  company: string | null;
  toDate: string;
  nature: string;
  count: number;
  warning?: string;
  bills: OutstandingBill[];
}> {
  const period = await clampReportPeriod(query.company, query.toDate, query.toDate);
  const report = query.nature === "receivable" ? "Bills Receivable" : "Bills Payable";
  const xml = await postTallyXml(
    reportXml(report, { company: query.company, fromDate: period.fromDate, toDate: period.toDate }),
  );
  const bills = parseOutstanding(xml);
  return {
    company: query.company ?? period.companyName ?? null,
    toDate: period.toDate,
    nature: query.nature,
    count: query.limit ? Math.min(bills.length, query.limit) : bills.length,
    ...(period.warning ? { warning: period.warning } : {}),
    bills: query.limit ? bills.slice(0, query.limit) : bills,
  };
}

function parseOutstanding(xml: string): OutstandingBill[] {
  const parsed = parseTallyXml(xml);
  const bills: OutstandingBill[] = [];
  for (const node of collectElements(parsed, "BILLFIXED").concat(collectElements(parsed, "BILL"))) {
    const amount =
      findTaggedText(node, "BILLCL") ??
      findTaggedText(node, "AMOUNT") ??
      findTaggedText(node, "BILLOSAMT");
    const party = findTaggedText(node, "BILLPARTY") ?? findTaggedText(node, "PARTYNAME") ?? readField(node, "NAME");
    const reference = findTaggedText(node, "BILLREF") ?? findTaggedText(node, "NAME");
    const date = fromTallyDate(findTaggedText(node, "BILLDATE") ?? findTaggedText(node, "DATE") ?? undefined);
    const overdue = findTaggedText(node, "BILLOVERDUE") ?? findTaggedText(node, "OVERDUEDAYS");
    if (!party && !reference && amount == null) continue;
    bills.push({
      date,
      reference: reference?.trim() || null,
      party: party?.trim() || null,
      amount: parseTallyAmount(amount ?? "0"),
      overdueDays: overdue && Number.isFinite(Number(overdue)) ? Number(overdue) : null,
    });
  }
  if (bills.length === 0) {
    // Last resort: pair display names with amounts from the report dump.
    for (const row of parseDspAccountReport(xml)) {
      bills.push({
        date: null,
        reference: row.name,
        party: row.name,
        amount: row.closingBalance ?? 0,
        overdueDays: null,
      });
    }
  }
  return bills;
}

export async function getLedgerBalance(query: {
  company?: string;
  ledgerName: string;
  toDate: string;
}): Promise<{ company: string | null; ledgerName: string; toDate: string; amount: number; side: string; warning?: string }> {
  const period = await clampReportPeriod(query.company, query.toDate, query.toDate);
  const xml = await postTallyXml(
    collectionXml({
      id: "MCP Ledger Balance",
      type: "Ledger",
      fetch: ["Name", "ClosingBalance"],
      company: query.company,
      toDate: period.toDate,
    }),
  );
  const node = collectElements(parseTallyXml(xml), "LEDGER").find(
    (item) => (readField(item, "NAME") ?? "").toLowerCase() === query.ledgerName.trim().toLowerCase(),
  );
  if (!node) throw new Error(`Ledger "${query.ledgerName}" was not found.`);
  const amount = parseTallyAmount(readField(node, "CLOSINGBALANCE") ?? "0");
  return {
    company: query.company ?? period.companyName ?? null,
    ledgerName: query.ledgerName,
    toDate: period.toDate,
    amount: roundMoney(amount),
    side: balanceSide(amount) || "flat",
    ...(period.warning ? { warning: period.warning } : {}),
  };
}

import { postTallyXml } from "./client.js";
import { dataExportXml } from "./export.js";
import { listLedgers, listMasters, type LedgerRecord, type MasterRecord } from "./masters.js";
import { clampReportPeriod } from "./period.js";
import { balanceSide, escapeXml, fromTallyDate, parseTallyAmount, roundMoney } from "./values.js";
import { getBuiltInReport, parseStockSummaryReport } from "./reports.js";
import { listVouchers } from "./vouchers.js";

const SIGN = "Signed amounts: negative = debit, positive = credit.";

async function exportReport(
  reportId: string,
  query: { company?: string; fromDate?: string; toDate?: string; extra?: string },
): Promise<{ xml: string; fromDate: string; toDate: string; companyName?: string; warning?: string }> {
  const toDate = query.toDate ?? new Date().toISOString().slice(0, 10);
  const fromDate = query.fromDate ?? toDate;
  const period = await clampReportPeriod(query.company, fromDate, toDate);
  const xml = await postTallyXml(
    dataExportXml(reportId, {
      company: query.company,
      fromDate: period.fromDate,
      toDate: period.toDate,
      extra: query.extra,
    }),
  );
  return {
    xml,
    fromDate: period.fromDate,
    toDate: period.toDate,
    companyName: period.companyName,
    ...(period.warning ? { warning: period.warning } : {}),
  };
}

// ——— Outstanding / bills ————————————————————————————————————————————————

export interface BillDetail {
  date: string | null;
  dueDate: string | null;
  reference: string | null;
  party: string | null;
  closingAmount: number;
  overdueDays: number | null;
  transactions: Array<{
    date: string | null;
    voucherType: string | null;
    voucherNumber: string | null;
    amount: number;
    item: string | null;
    quantity: string | null;
    rate: string | null;
  }>;
}

/** Parse Bills Receivable / Payable flat XML into bill groups with voucher lines. */
export function parseBillsDetailed(xml: string): BillDetail[] {
  // Sequential walk using split by BILLFIXED
  const parts = xml.split(/<BILLFIXED\b[^>]*>/i).slice(1);
  const bills: BillDetail[] = [];
  for (const part of parts) {
    const headerEnd = part.indexOf("</BILLFIXED>");
    const header = headerEnd >= 0 ? part.slice(0, headerEnd) : "";
    const rest = headerEnd >= 0 ? part.slice(headerEnd + "</BILLFIXED>".length) : part;
    const nextFixed = rest.search(/<BILLFIXED\b/i);
    const body = nextFixed >= 0 ? rest.slice(0, nextFixed) : rest;

    const date = fromTallyDate(header.match(/<BILLDATE>([^<]*)<\/BILLDATE>/i)?.[1]);
    const reference = header.match(/<BILLREF>([^<]*)<\/BILLREF>/i)?.[1]?.trim() || null;
    const party = header.match(/<BILLPARTY>([^<]*)<\/BILLPARTY>/i)?.[1]?.trim() || null;
    const closingAmount = parseTallyAmount(body.match(/<BILLCL>([^<]*)<\/BILLCL>/i)?.[1] ?? "0");
    const dueDate = fromTallyDate(body.match(/<BILLDUE>([^<]*)<\/BILLDUE>/i)?.[1]);
    const overdueRaw = body.match(/<BILLOVERDUE>([^<]*)<\/BILLOVERDUE>/i)?.[1]?.trim();
    const overdueDays = overdueRaw && Number.isFinite(Number(overdueRaw)) ? Number(overdueRaw) : null;

    const transactions: BillDetail["transactions"] = [];
    const vchDates = [...body.matchAll(/<BILLVCHDATE>([^<]*)<\/BILLVCHDATE>/gi)].map((m) => m[1]);
    const vchTypes = [...body.matchAll(/<BILLVCHTYPE>([^<]*)<\/BILLVCHTYPE>/gi)].map((m) => m[1]);
    const vchNums = [...body.matchAll(/<BILLVCHNUMBER>([^<]*)<\/BILLVCHNUMBER>/gi)].map((m) => m[1]);
    const vchAmts = [...body.matchAll(/<BILLVCHAMOUNT>([^<]*)<\/BILLVCHAMOUNT>/gi)].map((m) => m[1]);
    const items = [...body.matchAll(/<BILLINVITEM>([^<]*)<\/BILLINVITEM>/gi)].map((m) => m[1]);
    const qtys = [...body.matchAll(/<BILLINVQTY>([^<]*)<\/BILLINVQTY>/gi)].map((m) => m[1]);
    const rates = [...body.matchAll(/<BILLINVRATE>([^<]*)<\/BILLINVRATE>/gi)].map((m) => m[1]);
    const n = Math.max(vchDates.length, vchTypes.length, vchNums.length, vchAmts.length, items.length);
    for (let i = 0; i < n; i += 1) {
      transactions.push({
        date: fromTallyDate(vchDates[i]),
        voucherType: vchTypes[i]?.trim() || null,
        voucherNumber: vchNums[i]?.trim() || null,
        amount: parseTallyAmount(vchAmts[i] ?? "0"),
        item: items[i]?.trim() || null,
        quantity: qtys[i]?.trim() || null,
        rate: rates[i]?.trim() || null,
      });
    }

    bills.push({
      date,
      dueDate,
      reference,
      party,
      closingAmount: roundMoney(closingAmount),
      overdueDays,
      transactions,
    });
  }
  return bills;
}

export async function loadOutstandingBills(query: {
  company?: string;
  toDate: string;
  nature: "receivable" | "payable";
}): Promise<{ bills: BillDetail[]; company: string | null; toDate: string; warning?: string }> {
  const report = query.nature === "receivable" ? "Bills Receivable" : "Bills Payable";
  const exported = await exportReport(report, { company: query.company, fromDate: query.toDate, toDate: query.toDate });
  return {
    bills: parseBillsDetailed(exported.xml),
    company: query.company ?? exported.companyName ?? null,
    toDate: exported.toDate,
    ...(exported.warning ? { warning: exported.warning } : {}),
  };
}

export function summariseOutstanding(bills: BillDetail[]) {
  const byParty = new Map<string, { party: string; billCount: number; amount: number; maxOverdueDays: number | null }>();
  let total = 0;
  for (const bill of bills) {
    total += bill.closingAmount;
    const key = bill.party ?? "(unknown)";
    const row = byParty.get(key) ?? { party: key, billCount: 0, amount: 0, maxOverdueDays: null };
    row.billCount += 1;
    row.amount = roundMoney(row.amount + bill.closingAmount);
    if (bill.overdueDays != null) {
      row.maxOverdueDays = row.maxOverdueDays == null ? bill.overdueDays : Math.max(row.maxOverdueDays, bill.overdueDays);
    }
    byParty.set(key, row);
  }
  return {
    billCount: bills.length,
    partyCount: byParty.size,
    totalAmount: roundMoney(total),
    side: balanceSide(total) || "flat",
    byParty: [...byParty.values()].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)),
  };
}

export function summariseOutstandingAgeing(bills: BillDetail[]) {
  const buckets = [
    { label: "Not due / 0–30 days", min: 0, max: 30, billCount: 0, amount: 0 },
    { label: "31–60 days", min: 31, max: 60, billCount: 0, amount: 0 },
    { label: "61–90 days", min: 61, max: 90, billCount: 0, amount: 0 },
    { label: "91–180 days", min: 91, max: 180, billCount: 0, amount: 0 },
    { label: "Over 180 days", min: 181, max: Number.POSITIVE_INFINITY, billCount: 0, amount: 0 },
  ];
  for (const bill of bills) {
    const days = bill.overdueDays ?? 0;
    const bucket = buckets.find((b) => days >= b.min && days <= b.max) ?? buckets[buckets.length - 1]!;
    bucket.billCount += 1;
    bucket.amount = roundMoney(bucket.amount + bill.closingAmount);
  }
  return {
    buckets: buckets.map((b) => ({
      label: b.label,
      billCount: b.billCount,
      amount: b.amount,
      side: balanceSide(b.amount) || "flat",
    })),
    totalAmount: roundMoney(bills.reduce((sum, b) => sum + b.closingAmount, 0)),
  };
}

export function filterUnadjustedBills(bills: BillDetail[]): BillDetail[] {
  return bills.filter((bill) => {
    const ref = (bill.reference ?? "").trim().toLowerCase();
    return !ref || ref === "on account" || ref === "onacct" || ref === "advance" || ref === "new ref";
  });
}

export async function getGroupOutstandings(query: {
  company?: string;
  toDate: string;
  limit?: number;
}): Promise<{ company: string | null; toDate: string; signConvention: string; rowCount: number; rows: Array<{ name: string; closingBalance: number; side: string }>; warning?: string }> {
  const exported = await exportReport("Group Outstandings", {
    company: query.company,
    fromDate: query.toDate,
    toDate: query.toDate,
  });
  const rows = parseNameClosingPairs(exported.xml, "DSPACCNAME", "DSPACCINFO").map((row) => ({
    name: row.name,
    closingBalance: row.closingBalance,
    side: balanceSide(row.closingBalance) || "flat",
  }));
  const limited = query.limit ? rows.slice(0, query.limit) : rows;
  return {
    company: query.company ?? exported.companyName ?? null,
    toDate: exported.toDate,
    signConvention: SIGN,
    rowCount: limited.length,
    rows: limited,
    ...(exported.warning ? { warning: exported.warning } : {}),
  };
}

function parseNameClosingPairs(
  xml: string,
  nameTag: string,
  infoTag: string,
): Array<{ name: string; closingBalance: number }> {
  const names = [...xml.matchAll(new RegExp(`<${nameTag}[^>]*>[\\s\\S]*?<DSPDISPNAME>([^<]*)</DSPDISPNAME>[\\s\\S]*?</${nameTag}>`, "gi"))];
  const infos = [...xml.matchAll(new RegExp(`<${infoTag}[^>]*>([\\s\\S]*?)</${infoTag}>`, "gi"))];
  const count = Math.min(names.length, infos.length);
  const rows: Array<{ name: string; closingBalance: number }> = [];
  for (let i = 0; i < count; i += 1) {
    const name = names[i]?.[1]?.trim();
    const info = infos[i]?.[1] ?? "";
    if (!name) continue;
    const dr = info.match(/<DSPCLDRAMTA>([^<]*)<\/DSPCLDRAMTA>/i)?.[1];
    const cr = info.match(/<DSPCLCRAMTA>([^<]*)<\/DSPCLCRAMTA>/i)?.[1];
    const cl = info.match(/<DSPCLAMTA>([^<]*)<\/DSPCLAMTA>/i)?.[1];
    let amount = 0;
    if (cl && cl.trim()) amount = parseTallyAmount(cl);
    else {
      const d = dr && dr.trim() ? parseTallyAmount(dr) : 0;
      const c = cr && cr.trim() ? parseTallyAmount(cr) : 0;
      // Dr amounts often already negative in Tally; Cr positive.
      amount = d + c;
      if (d && !String(dr).includes("-")) amount = -Math.abs(d) + Math.abs(c);
    }
    rows.push({ name, closingBalance: roundMoney(amount) });
  }
  return rows;
}

// ——— Stock ————————————————————————————————————————————————————————————————

export async function getStockGroupBalance(query: {
  company?: string;
  fromDate: string;
  toDate: string;
  limit?: number;
}) {
  const exported = await exportReport("Stock Group Summary", {
    company: query.company,
    fromDate: query.fromDate,
    toDate: query.toDate,
  });
  let rows = parseStockSummaryReport(exported.xml);
  if (query.limit) rows = rows.slice(0, query.limit);
  return {
    report: "Stock Group Summary",
    company: query.company ?? exported.companyName ?? null,
    fromDate: exported.fromDate,
    toDate: exported.toDate,
    signConvention: SIGN,
    rowCount: rows.length,
    rows,
    ...(exported.warning ? { warning: exported.warning } : {}),
  };
}

export async function getGodownSummary(query: {
  company?: string;
  fromDate: string;
  toDate: string;
  limit?: number;
}) {
  const exported = await exportReport("Godown Summary", {
    company: query.company,
    fromDate: query.fromDate,
    toDate: query.toDate,
  });
  let rows = parseStockSummaryReport(exported.xml);
  if (query.limit) rows = rows.slice(0, query.limit);
  return {
    report: "Godown Summary",
    company: query.company ?? exported.companyName ?? null,
    fromDate: exported.fromDate,
    toDate: exported.toDate,
    signConvention: SIGN,
    rowCount: rows.length,
    rows,
    ...(exported.warning ? { warning: exported.warning } : {}),
  };
}

export interface MovementRow {
  name: string;
  inQty: string | null;
  inValue: number;
  outQty: string | null;
  outValue: number;
  grossMargin: number;
}

export function parseMovementAnalysis(xml: string): MovementRow[] {
  const pairs = pairSequential(xml, ["DSPACCNAME"], ["STKANALINFO"], ["SSBATCHNAME"]);
  return pairs.map(({ name, body }) => {
    const inQty = body.match(/<STKINQTY>([^<]*)<\/STKINQTY>/i)?.[1]?.trim() || null;
    const outQty = body.match(/<STKOUTQTY>([^<]*)<\/STKOUTQTY>/i)?.[1]?.trim() || null;
    const inValue = parseTallyAmount(body.match(/<STKINVALUE>([^<]*)<\/STKINVALUE>/i)?.[1] ?? "0");
    const outValue = parseTallyAmount(body.match(/<STKOUTVALUE>([^<]*)<\/STKOUTVALUE>/i)?.[1] ?? "0");
    // Out (sales) positive credit-ish; in (purchase) often negative. Margin ≈ out − |in| when both present.
    const grossMargin = roundMoney(outValue + inValue);
    return {
      name,
      inQty: inQty || null,
      inValue: roundMoney(inValue),
      outQty: outQty || null,
      outValue: roundMoney(outValue),
      grossMargin,
    };
  });
}

export async function getStockMovement(query: {
  company?: string;
  fromDate: string;
  toDate: string;
  nameContains?: string;
  limit?: number;
}) {
  const exported = await exportReport("Movement Analysis", {
    company: query.company,
    fromDate: query.fromDate,
    toDate: query.toDate,
  });
  let rows = parseMovementAnalysis(exported.xml);
  const needle = query.nameContains?.trim().toLowerCase();
  if (needle) rows = rows.filter((row) => row.name.toLowerCase().includes(needle));
  if (query.limit) rows = rows.slice(0, query.limit);
  return {
    report: "Movement Analysis",
    company: query.company ?? exported.companyName ?? null,
    fromDate: exported.fromDate,
    toDate: exported.toDate,
    signConvention: SIGN,
    rowCount: rows.length,
    rows,
    ...(exported.warning ? { warning: exported.warning } : {}),
  };
}

export async function getStockProfitability(query: {
  company?: string;
  fromDate: string;
  toDate: string;
  limit?: number;
}) {
  const movement = await getStockMovement(query);
  const rows = movement.rows
    .filter((row) => row.outValue !== 0 || row.inValue !== 0)
    .map((row) => ({
      name: row.name,
      inValue: row.inValue,
      outValue: row.outValue,
      grossMargin: row.grossMargin,
      marginPercent:
        row.outValue !== 0 ? roundMoney((row.grossMargin / Math.abs(row.outValue)) * 100) : null,
    }))
    .sort((a, b) => Math.abs(b.grossMargin) - Math.abs(a.grossMargin));
  return {
    ...movement,
    report: "Stock Profitability (from Movement Analysis)",
    rows: query.limit ? rows.slice(0, query.limit) : rows,
    rowCount: query.limit ? Math.min(rows.length, query.limit) : rows.length,
  };
}

export async function getStockVouchers(query: {
  company?: string;
  fromDate: string;
  toDate: string;
  stockItemName: string;
  limit?: number;
}) {
  const exported = await exportReport("Stock Vouchers", {
    company: query.company,
    fromDate: query.fromDate,
    toDate: query.toDate,
    extra: `<STOCKITEMNAME>${escapeXml(query.stockItemName)}</STOCKITEMNAME>`,
  });
  const rows = parseStockVoucherRegister(exported.xml);
  const limited = query.limit ? rows.slice(0, query.limit) : rows;
  return {
    report: "Stock Vouchers",
    company: query.company ?? exported.companyName ?? null,
    stockItemName: query.stockItemName,
    fromDate: exported.fromDate,
    toDate: exported.toDate,
    rowCount: limited.length,
    rows: limited,
    ...(exported.warning ? { warning: exported.warning } : {}),
  };
}

function parseStockVoucherRegister(xml: string) {
  const dates = [...xml.matchAll(/<DSPVCHDATE>([^<]*)<\/DSPVCHDATE>/gi)];
  const types = [...xml.matchAll(/<DSPVCHTYPE>([^<]*)<\/DSPVCHTYPE>/gi)];
  const inQtys = [...xml.matchAll(/<DSPVCHINQTY>([^<]*)<\/DSPVCHINQTY>/gi)];
  const inAmts = [...xml.matchAll(/<DSPVCHINAMT>([^<]*)<\/DSPVCHINAMT>/gi)];
  const outQtys = [...xml.matchAll(/<DSPVCHOUTQTY>([^<]*)<\/DSPVCHOUTQTY>/gi)];
  const outAmts = [...xml.matchAll(/<DSPVCHNETTOUTAMT>([^<]*)<\/DSPVCHNETTOUTAMT>/gi)];
  const accounts = [...xml.matchAll(/<DSPVCHEXPLACCOUNT>([^<]*)<\/DSPVCHEXPLACCOUNT>/gi)];
  const n = dates.length;
  const rows = [];
  for (let i = 0; i < n; i += 1) {
    rows.push({
      date: fromTallyDate(dates[i]?.[1]),
      voucherType: types[i]?.[1]?.trim() || null,
      account: accounts[i]?.[1]?.trim() || null,
      inQty: inQtys[i]?.[1]?.trim() || null,
      inAmount: parseTallyAmount(inAmts[i]?.[1] ?? "0"),
      outQty: outQtys[i]?.[1]?.trim() || null,
      outAmount: parseTallyAmount(outAmts[i]?.[1] ?? "0"),
    });
  }
  return rows;
}

// ——— Ledger ——————————————————————————————————————————————————————————————

export async function getLedgerGroupBalance(query: {
  company?: string;
  toDate: string;
  limit?: number;
}) {
  const exported = await exportReport("Group Summary", {
    company: query.company,
    fromDate: query.toDate,
    toDate: query.toDate,
  });
  let rows = parseNameClosingPairs(exported.xml, "DSPACCNAME", "DSPACCINFO").map((row) => ({
    ...row,
    side: balanceSide(row.closingBalance) || "flat",
  }));
  if (query.limit) rows = rows.slice(0, query.limit);
  return {
    report: "Group Summary",
    company: query.company ?? exported.companyName ?? null,
    toDate: exported.toDate,
    signConvention: SIGN,
    rowCount: rows.length,
    rows,
    ...(exported.warning ? { warning: exported.warning } : {}),
  };
}

export async function getLedgerVoucherRegister(query: {
  company?: string;
  fromDate: string;
  toDate: string;
  ledgerName: string;
  limit?: number;
}) {
  const exported = await exportReport("Ledger Vouchers", {
    company: query.company,
    fromDate: query.fromDate,
    toDate: query.toDate,
    extra: `<LEDGERNAME>${escapeXml(query.ledgerName)}</LEDGERNAME>`,
  });
  const rows = parseLedgerVoucherRegister(exported.xml);
  const limited = query.limit ? rows.slice(0, query.limit) : rows;
  return {
    report: "Ledger Vouchers",
    company: query.company ?? exported.companyName ?? null,
    ledgerName: query.ledgerName,
    fromDate: exported.fromDate,
    toDate: exported.toDate,
    rowCount: limited.length,
    rows: limited,
    ...(exported.warning ? { warning: exported.warning } : {}),
  };
}

function parseLedgerVoucherRegister(xml: string) {
  // Head rows are marked by DSPVCHDATE + DSPVCHTYPE
  const blocks = xml.split(/<DSPVCHDATE>/i).slice(1);
  const rows = [];
  for (const block of blocks) {
    const date = fromTallyDate(block.match(/^([^<]*)<\/DSPVCHDATE>/i)?.[1]);
    const voucherType = block.match(/<DSPVCHTYPE>([^<]*)<\/DSPVCHTYPE>/i)?.[1]?.trim() || null;
    const debit = parseTallyAmount(block.match(/<DSPVCHDRAMT>([^<]*)<\/DSPVCHDRAMT>/i)?.[1] ?? "0");
    const credit = parseTallyAmount(block.match(/<DSPVCHCRAMT>([^<]*)<\/DSPVCHCRAMT>/i)?.[1] ?? "0");
    const particulars = block.match(/<DSPVCHLEDACCOUNT>([^<]*)<\/DSPVCHLEDACCOUNT>/i)?.[1]?.trim() || null;
    rows.push({
      date,
      voucherType,
      particulars,
      debit: roundMoney(debit),
      credit: roundMoney(credit),
      amount: roundMoney(debit || credit),
    });
  }
  return rows;
}

export async function summariseLedgerBalance(query: {
  company?: string;
  toDate: string;
  nameContains?: string;
  limit?: number;
}) {
  const ledgers = await listLedgers({ company: query.company, nameContains: query.nameContains, limit: query.limit ?? 1000 });
  const rows = ledgers
    .filter((ledger) => ledger.closingBalance != null && ledger.closingBalance !== 0)
    .map((ledger) => ({
      name: ledger.name,
      parent: ledger.parent,
      closingBalance: ledger.closingBalance ?? 0,
      side: balanceSide(ledger.closingBalance ?? 0) || "flat",
    }));
  const total = roundMoney(rows.reduce((sum, row) => sum + row.closingBalance, 0));
  return {
    company: query.company ?? null,
    toDate: query.toDate,
    signConvention: SIGN,
    note: "Balances are for the period currently open in Tally (list_ledgers). For a specific as-on date use get_ledger_balance per ledger.",
    count: rows.length,
    totalClosing: total,
    rows: query.limit ? rows.slice(0, query.limit) : rows,
  };
}

// ——— Advanced reports ————————————————————————————————————————————————

export async function getRatioAnalysis(query: { company?: string; toDate: string }) {
  const exported = await exportReport("Ratio Analysis", {
    company: query.company,
    fromDate: query.toDate,
    toDate: query.toDate,
  });
  const names = [...exported.xml.matchAll(/<RATIONAME>([^<]*)<\/RATIONAME>/gi)].map((m) => m[1]?.trim() ?? "");
  const values = [...exported.xml.matchAll(/<RATIOVALUE>([^<]*)<\/RATIOVALUE>/gi)].map((m) => m[1]?.trim() ?? "");
  const rows = names.map((name, index) => ({ name, value: values[index] ?? "" }));
  return {
    report: "Ratio Analysis",
    company: query.company ?? exported.companyName ?? null,
    toDate: exported.toDate,
    rowCount: rows.length,
    rows,
    ...(exported.warning ? { warning: exported.warning } : {}),
  };
}

export async function getCashOrFundFlow(
  kind: "Cash Flow" | "Funds Flow" | "Cash Flow Projection",
  query: { company?: string; fromDate: string; toDate: string },
) {
  const exported = await exportReport(kind, {
    company: query.company,
    fromDate: query.fromDate,
    toDate: query.toDate,
  });
  if (kind === "Cash Flow Projection") {
    const names = [...exported.xml.matchAll(/<CFPPARTICULARS>([^<]*)<\/CFPPARTICULARS>/gi)].map((m) => m[1]?.trim() ?? "");
    const values = [...exported.xml.matchAll(/<CFPVALUE>([^<]*)<\/CFPVALUE>/gi)].map((m) => m[1]?.trim() ?? "");
    const rows = names.map((name, index) => ({
      name,
      valueText: values[index] ?? "",
      amount: parseTallyAmount((values[index] ?? "").replace(/,/g, "") || "0"),
    }));
    return {
      report: kind,
      company: query.company ?? exported.companyName ?? null,
      fromDate: exported.fromDate,
      toDate: exported.toDate,
      signConvention: SIGN,
      rowCount: rows.length,
      rows,
      ...(exported.warning ? { warning: exported.warning } : {}),
    };
  }
  const periods = [...exported.xml.matchAll(/<DSPPERIOD>([^<]*)<\/DSPPERIOD>/gi)].map((m) => m[1]?.trim() ?? "");
  const infos = [...exported.xml.matchAll(/<DSPACCINFO[^>]*>([\s\S]*?)<\/DSPACCINFO>/gi)].map((m) => m[1] ?? "");
  const rows = periods.map((period, index) => {
    const info = infos[index] ?? "";
    const inflow = parseTallyAmount(info.match(/<DSPDRAMTA>([^<]*)<\/DSPDRAMTA>/i)?.[1] ?? "0");
    const outflow = parseTallyAmount(info.match(/<DSPCRAMTA>([^<]*)<\/DSPCRAMTA>/i)?.[1] ?? "0");
    const closing = parseTallyAmount(info.match(/<DSPCLAMTA>([^<]*)<\/DSPCLAMTA>/i)?.[1] ?? "0");
    return {
      period,
      inflow: roundMoney(inflow),
      outflow: roundMoney(outflow),
      closing: roundMoney(closing),
    };
  });
  return {
    report: kind,
    company: query.company ?? exported.companyName ?? null,
    fromDate: exported.fromDate,
    toDate: exported.toDate,
    signConvention: SIGN,
    rowCount: rows.length,
    rows,
    ...(exported.warning ? { warning: exported.warning } : {}),
  };
}

export async function getStatisticsReport(query: { company?: string; fromDate: string; toDate: string }) {
  const exported = await exportReport("Statistics", {
    company: query.company,
    fromDate: query.fromDate,
    toDate: query.toDate,
  });
  const names = [...exported.xml.matchAll(/<STATNAME>([^<]*)<\/STATNAME>/gi)].map((m) => m[1]?.trim() ?? "");
  const values = [...exported.xml.matchAll(/<STATVALUE[^>]*>([\s\S]*?)<\/STATVALUE>/gi)].map((m) => m[1] ?? "");
  const rows = names.map((name, index) => {
    const block = values[index] ?? "";
    const direct = Number(block.match(/<STATDIRECT>([^<]*)<\/STATDIRECT>/i)?.[1]?.trim() || "0");
    const cancelled = Number(block.match(/<STATCANCELLED>([^<]*)<\/STATCANCELLED>/i)?.[1]?.trim() || "0");
    return { name, direct: Number.isFinite(direct) ? direct : 0, cancelled: Number.isFinite(cancelled) ? cancelled : 0 };
  });
  return {
    report: "Statistics",
    company: query.company ?? exported.companyName ?? null,
    fromDate: exported.fromDate,
    toDate: exported.toDate,
    rowCount: rows.length,
    totalVouchers: rows.reduce((sum, row) => sum + row.direct, 0),
    rows,
    ...(exported.warning ? { warning: exported.warning } : {}),
  };
}

export async function getFinancialStatements(query: {
  company?: string;
  fromDate: string;
  toDate: string;
  limit?: number;
}) {
  const [balanceSheet, profitLoss] = await Promise.all([
    getBuiltInReport("Balance Sheet", query),
    getBuiltInReport("Profit and Loss", query),
  ]);
  return {
    report: "Financial Statements",
    company: query.company ?? balanceSheet.company,
    fromDate: balanceSheet.fromDate,
    toDate: balanceSheet.toDate,
    signConvention: SIGN,
    balanceSheet,
    profitLoss,
  };
}

export async function summariseTransactionVouchers(query: {
  company?: string;
  fromDate: string;
  toDate: string;
}) {
  const [stats, vouchers] = await Promise.all([
    getStatisticsReport(query),
    listVouchers({
      company: query.company,
      fromDate: query.fromDate,
      toDate: query.toDate,
      limit: 5000,
    }),
  ]);
  const byType = new Map<string, number>();
  for (const voucher of vouchers) {
    const key = voucher.voucherType || "(unknown)";
    byType.set(key, (byType.get(key) ?? 0) + 1);
  }
  return {
    company: query.company ?? stats.company,
    fromDate: query.fromDate,
    toDate: query.toDate,
    statistics: stats.rows.filter((row) => row.direct > 0 || row.cancelled > 0),
    listedVoucherCount: vouchers.length,
    byType: [...byType.entries()]
      .map(([voucherType, count]) => ({ voucherType, count }))
      .sort((a, b) => b.count - a.count),
  };
}

// ——— Utilities ————————————————————————————————————————————————————————————

export async function smartFind(query: {
  company?: string;
  text: string;
  limit?: number;
}): Promise<{
  company: string | null;
  query: string;
  matches: Array<{ collection: string; name: string; parent: string | null }>;
}> {
  const text = query.text.trim().toLowerCase();
  if (!text) throw new Error("Smart find needs a non-empty search text.");
  const limit = query.limit ?? 50;
  const [ledgers, groups, stockItems, voucherTypes, godowns, units] = await Promise.all([
    listLedgers({ company: query.company }),
    listMasters("group", { company: query.company }),
    listMasters("stockitem", { company: query.company }),
    listMasters("vouchertype", { company: query.company }),
    listMasters("godown", { company: query.company }),
    listMasters("unit", { company: query.company }),
  ]);

  const matches: Array<{ collection: string; name: string; parent: string | null }> = [];
  const push = (collection: string, rows: Array<{ name: string; parent: string | null }>) => {
    for (const row of rows) {
      if (!row.name.toLowerCase().includes(text)) continue;
      matches.push({ collection, name: row.name, parent: row.parent });
      if (matches.length >= limit) return true;
    }
    return false;
  };

  push(
    "ledger",
    ledgers.map((row: LedgerRecord) => ({ name: row.name, parent: row.parent })),
  ) ||
    push(
      "group",
      groups.map((row: MasterRecord) => ({ name: row.name, parent: row.parent })),
    ) ||
    push(
      "stockitem",
      stockItems.map((row) => ({ name: row.name, parent: row.parent })),
    ) ||
    push(
      "vouchertype",
      voucherTypes.map((row) => ({ name: row.name, parent: row.parent })),
    ) ||
    push(
      "godown",
      godowns.map((row) => ({ name: row.name, parent: row.parent })),
    ) ||
    push(
      "unit",
      units.map((row) => ({ name: row.name, parent: row.parent })),
    );

  return { company: query.company ?? null, query: query.text.trim(), matches };
}

function pairSequential(
  xml: string,
  nameTags: string[],
  amountTags: string[],
  skipTags: string[] = [],
): Array<{ name: string; body: string }> {
  const tagAlt = [...nameTags, ...amountTags, ...skipTags].join("|");
  const re = new RegExp(`<(${tagAlt})\\b[^>]*>([\\s\\S]*?)<\\/\\1>`, "gi");
  const nameSet = new Set(nameTags.map((t) => t.toUpperCase()));
  const amountSet = new Set(amountTags.map((t) => t.toUpperCase()));
  const skipSet = new Set(skipTags.map((t) => t.toUpperCase()));
  const rows: Array<{ name: string; body: string }> = [];
  let pending: string | undefined;
  let skipNext = false;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml))) {
    const tag = match[1]!.toUpperCase();
    const body = match[2] ?? "";
    if (skipSet.has(tag)) {
      skipNext = true;
      continue;
    }
    if (nameSet.has(tag)) {
      pending = body.match(/<DSPDISPNAME>([^<]*)<\/DSPDISPNAME>/i)?.[1]?.trim();
      skipNext = false;
      continue;
    }
    if (amountSet.has(tag) && pending) {
      if (skipNext) {
        skipNext = false;
        continue;
      }
      rows.push({ name: pending, body });
      pending = undefined;
    }
  }
  return rows;
}

import { postTallyXml } from "./client.js";
import { collectElements, parseTallyXml, readField } from "./parse.js";
import { fromTallyDate, parseTallyAmount, escapeXml, toTallyDate } from "./values.js";

export interface VoucherListQuery {
  company?: string;
  fromDate: string;
  toDate: string;
  voucherType?: string;
  voucherNumber?: string;
  narrationContains?: string;
  limit?: number;
}

export interface VoucherSummary {
  date: string | null;
  voucherType: string | null;
  voucherNumber: string | null;
  narration: string | null;
  masterId: string | null;
  guid: string | null;
  remoteId: string | null;
  amount: number | null;
}

export function parseVouchers(xml: string): VoucherSummary[] {
  const nodes = collectElements(parseTallyXml(xml), "VOUCHER");
  const vouchers: VoucherSummary[] = [];
  for (const node of nodes) {
    const attrs = node as Record<string, unknown>;
    const remoteAttr =
      typeof attrs["@_REMOTEID"] === "string"
        ? attrs["@_REMOTEID"]
        : typeof attrs["@_remoteid"] === "string"
          ? attrs["@_remoteid"]
          : undefined;
    const masterId = readField(node, "MASTERID")?.trim() || null;
    vouchers.push({
      date: fromTallyDate(readField(node, "DATE")),
      voucherType: readField(node, "VOUCHERTYPENAME") ?? attr(node, "VCHTYPE"),
      voucherNumber: readField(node, "VOUCHERNUMBER")?.trim() || null,
      narration: readField(node, "NARRATION")?.trim() || null,
      masterId: masterId ? masterId.replace(/\s+/g, "") : null,
      guid: readField(node, "GUID")?.trim() || remoteAttr || null,
      remoteId: remoteAttr ?? readField(node, "GUID")?.trim() ?? null,
      amount: (() => {
        const raw = readField(node, "AMOUNT");
        return raw === undefined ? null : parseTallyAmount(raw);
      })(),
    });
  }
  vouchers.sort((left, right) => {
    const byDate = (left.date ?? "").localeCompare(right.date ?? "");
    if (byDate !== 0) return byDate;
    return (left.voucherNumber ?? "").localeCompare(right.voucherNumber ?? "", undefined, { numeric: true });
  });
  return vouchers;
}

export async function listVouchers(query: VoucherListQuery): Promise<VoucherSummary[]> {
  const xml = await postTallyXml(voucherCollectionXml(query));
  let vouchers = parseVouchers(xml).filter((row) => {
    if (!row.date) return false;
    return row.date >= query.fromDate && row.date <= query.toDate;
  });
  if (query.voucherType) {
    const wanted = query.voucherType.trim().toLowerCase();
    vouchers = vouchers.filter((row) => (row.voucherType ?? "").toLowerCase() === wanted);
  }
  if (query.voucherNumber) {
    const wanted = query.voucherNumber.trim();
    vouchers = vouchers.filter((row) => (row.voucherNumber ?? "") === wanted);
  }
  if (query.narrationContains?.trim()) {
    const needle = query.narrationContains.trim().toLowerCase();
    vouchers = vouchers.filter((row) => (row.narration ?? "").toLowerCase().includes(needle));
  }
  const limit = query.limit ?? 200;
  return vouchers.slice(0, limit);
}

export function findVoucherMatch(
  vouchers: VoucherSummary[],
  target: { date: string; voucherType: string; voucherNumber: string },
): VoucherSummary | undefined {
  const type = target.voucherType.trim().toLowerCase();
  const number = target.voucherNumber.trim();
  return vouchers.find(
    (row) =>
      row.date === target.date &&
      (row.voucherType ?? "").toLowerCase() === type &&
      (row.voucherNumber ?? "") === number,
  );
}

function voucherCollectionXml(query: VoucherListQuery): string {
  const statics = [
    "<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>",
    query.company ? `<SVCURRENTCOMPANY>${escapeXml(query.company)}</SVCURRENTCOMPANY>` : "",
    `<SVFROMDATE>${escapeXml(toTallyDate(query.fromDate))}</SVFROMDATE>`,
    `<SVTODATE>${escapeXml(toTallyDate(query.toDate))}</SVTODATE>`,
  ]
    .filter(Boolean)
    .join("");

  return `<?xml version="1.0" encoding="utf-16"?>
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>MCP Vouchers</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>${statics}</STATICVARIABLES>
      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="MCP Vouchers" ISMODIFY="No">
            <TYPE>Voucher</TYPE>
            <FETCH>Date, VoucherTypeName, VoucherNumber, Narration, MasterID, Guid, Amount</FETCH>
          </COLLECTION>
        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>`;
}

function attr(node: Record<string, unknown>, name: string): string | null {
  const key = Object.keys(node).find((item) => item.replace(/^@_/, "").toUpperCase() === name.toUpperCase());
  if (!key) return null;
  const value = node[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

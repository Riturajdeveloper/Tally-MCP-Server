import { getTrialBalanceConfig } from "../config/store.js";
import {
  resolveTrialBalanceLayout,
  type TrialBalanceColumnId,
  type TrialBalanceLayout,
  type TrialBalanceOverrides,
} from "../config/settings.js";
import { postTallyXml } from "./client.js";
import { listLedgerNames, listMasters, type LedgerRecord, type MasterRecord } from "./masters.js";
import { collectElements, findTaggedText, parseTallyXml } from "./parse.js";
import { clampReportPeriod } from "./period.js";
import { balanceSide, isZeroMoney, parseTallyMagnitude, roundMoney, signedBalance } from "./values.js";
import { trialBalanceXml } from "./xml.js";

export interface TrialBalanceQuery extends TrialBalanceOverrides {
  company?: string;
  fromDate: string;
  toDate: string;
  configName?: string;
  nameContains?: string;
  limit?: number;
}

export interface TrialBalanceReportRow {
  name: string;
  openingBalance: number;
  debit: number;
  credit: number;
  closingBalance: number;
}

export interface TrialBalanceResult {
  company: string | null;
  fromDate: string;
  toDate: string;
  configName: string | null;
  columns: TrialBalanceColumnId[];
  hideZero: boolean;
  group: string | null;
  signConvention: string;
  sources: { ledgers: number; reportRows: number; ledgerRows: number };
  rowCount: number;
  totalMatched: number;
  truncated: boolean;
  warning?: string;
  rows: Record<string, string | number>[];
}

const SIGN_CONVENTION =
  "Signed balances use Tally's convention: a negative number is a debit balance and a positive number is a credit balance. Debit and credit are period totals and are positive numbers. Amounts are in the company's base currency.";

export function parseTrialBalanceReport(xml: string): TrialBalanceReportRow[] {
  const parsed = parseTallyXml(xml);
  const names = collectElements(parsed, "DSPACCNAME");
  const infos = collectElements(parsed, "DSPACCINFO");
  if (names.length === 0 && infos.length === 0) return [];
  if (names.length !== infos.length) {
    throw new Error(
      `Tally returned ${names.length} account names and ${infos.length} amount blocks for the Trial Balance, so the rows could not be paired.`,
    );
  }

  const rows: TrialBalanceReportRow[] = [];
  for (let index = 0; index < names.length; index += 1) {
    const nameNode = names[index];
    const infoNode = infos[index];
    if (!nameNode || !infoNode) continue;
    const name = findTaggedText(nameNode, "DSPDISPNAME")?.trim();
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
        findTaggedText(infoNode, "DSPCLAMTA"),
        findTaggedText(infoNode, "DSPCLDRAMTA"),
        findTaggedText(infoNode, "DSPCLCRAMTA"),
      ),
    });
  }
  return rows;
}

export function buildTrialBalance(input: {
  reportRows: TrialBalanceReportRow[];
  ledgers: LedgerRecord[];
  groups: MasterRecord[];
  layout: TrialBalanceLayout;
  company?: string;
  fromDate: string;
  toDate: string;
  configName?: string;
  nameContains?: string;
  limit?: number;
}): TrialBalanceResult {
  const ledgerByName = new Map(input.ledgers.map((ledger) => [ledger.name, ledger]));
  const matched: Array<TrialBalanceReportRow & { parent: string }> = [];
  let unmatched = 0;
  for (const row of input.reportRows) {
    const ledger = ledgerByName.get(row.name);
    if (!ledger) {
      unmatched += 1;
      continue;
    }
    matched.push({ ...row, parent: ledger.parent ?? "" });
  }

  const warnings: string[] = [];
  let usedGroupHeadings = false;
  let source = matched;
  if (matched.length === 0 && input.reportRows.length > 0) {
    source = input.reportRows.map((row) => ({ ...row, parent: "" }));
    usedGroupHeadings = true;
    warnings.push(
      "None of the Trial Balance names matched a ledger, so group headings are included. Summing every row can count a group and its ledgers twice.",
    );
  } else if (unmatched > 0) {
    warnings.push(`${unmatched} group heading rows were left out so the ledgers are not double-counted.`);
  }

  const groupParents = new Map(input.groups.map((group) => [group.name.toLowerCase(), group.parent ?? ""]));
  if (input.layout.group && !usedGroupHeadings) {
    const before = source.length;
    source = source.filter((row) => groupMatches(row.parent, input.layout.group ?? "", groupParents));
    if (before > 0 && source.length === 0) warnings.push(`No ledgers are under the group "${input.layout.group}".`);
  } else if (input.layout.group && usedGroupHeadings) {
    warnings.push(`The group filter "${input.layout.group}" was not applied because ledger parents were not available.`);
  }

  const needle = input.nameContains?.trim().toLowerCase();
  if (needle) {
    const before = source.length;
    source = source.filter((row) => row.name.toLowerCase().includes(needle));
    if (before > 0 && source.length === 0) warnings.push(`No ledgers have a name containing "${input.nameContains?.trim()}".`);
  }

  if (input.layout.hideZero) {
    source = source.filter((row) => !isZeroRow(row));
  }

  source.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
  const totalMatched = source.length;
  const limited = input.limit === undefined ? source : source.slice(0, input.limit);
  const warning = warnings.join(" ");

  return {
    company: input.company ?? null,
    fromDate: input.fromDate,
    toDate: input.toDate,
    configName: input.configName ?? null,
    columns: input.layout.columns,
    hideZero: input.layout.hideZero,
    group: input.layout.group ?? null,
    signConvention: SIGN_CONVENTION,
    sources: {
      ledgers: input.ledgers.length,
      reportRows: input.reportRows.length,
      ledgerRows: matched.length,
    },
    rowCount: limited.length,
    totalMatched,
    truncated: input.limit !== undefined && totalMatched > input.limit,
    ...(warning ? { warning } : {}),
    rows: limited.map((row) => projectRow(row, input.layout.columns)),
  };
}

export async function getTrialBalance(query: TrialBalanceQuery): Promise<TrialBalanceResult> {
  const saved = query.configName ? await getTrialBalanceConfig(query.configName) : undefined;
  if (query.configName && !saved) {
    throw new Error(`No saved Trial Balance layout is named "${query.configName}". Use list_report_configs to see the saved names.`);
  }
  const layout = resolveTrialBalanceLayout(saved, {
    columns: query.columns,
    hideZero: query.hideZero,
    group: query.group,
  });

  const period = await clampReportPeriod(query.company, query.fromDate, query.toDate);
  // Fetch the report before the ledger list. Tally drops the socket if a date is past the
  // company period end, and listing masters first then hammering the report made Claude retries worse.
  const reportXml = await postTallyXml(
    trialBalanceXml({ company: query.company, fromDate: period.fromDate, toDate: period.toDate }),
  );
  const ledgers = await listLedgerNames(query.company);
  const groups = layout.group ? await listMasters("group", { company: query.company }) : [];

  const result = buildTrialBalance({
    reportRows: parseTrialBalanceReport(reportXml),
    ledgers,
    groups,
    layout,
    company: query.company,
    fromDate: period.fromDate,
    toDate: period.toDate,
    configName: query.configName,
    nameContains: query.nameContains,
    limit: query.limit,
  });
  if (period.warning) {
    result.warning = result.warning ? `${period.warning} ${result.warning}` : period.warning;
  }
  return result;
}

function projectRow(row: TrialBalanceReportRow & { parent: string }, columns: readonly TrialBalanceColumnId[]): Record<string, string | number> {
  const values: Record<TrialBalanceColumnId, string | number> = {
    name: row.name,
    parent: row.parent,
    opening_balance: roundMoney(row.openingBalance),
    opening_side: balanceSide(row.openingBalance),
    debit: roundMoney(row.debit),
    credit: roundMoney(row.credit),
    closing_balance: roundMoney(row.closingBalance),
    closing_side: balanceSide(row.closingBalance),
  };
  const projected: Record<string, string | number> = {};
  for (const column of columns) projected[column] = values[column];
  return projected;
}

function groupMatches(parent: string, wanted: string, groups: Map<string, string>): boolean {
  const target = wanted.trim().toLowerCase();
  let current = parent.trim();
  const seen = new Set<string>();
  while (current && !seen.has(current.toLowerCase())) {
    if (current.toLowerCase() === target) return true;
    seen.add(current.toLowerCase());
    const next = groups.get(current.toLowerCase());
    if (!next?.trim() || next.trim().toLowerCase() === "primary") return false;
    current = next;
  }
  return false;
}

function isZeroRow(row: TrialBalanceReportRow): boolean {
  return isZeroMoney(row.openingBalance) && isZeroMoney(row.debit) && isZeroMoney(row.credit) && isZeroMoney(row.closingBalance);
}

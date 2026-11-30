const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** Convert `YYYY-MM-DD` into the day-month-year form Tally's static variables accept. */
export function toTallyDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) throw new Error(`Use a date in YYYY-MM-DD form. Received "${isoDate}".`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) {
    throw new Error(`"${isoDate}" is not a real calendar date.`);
  }
  const monthName = MONTHS[month - 1];
  if (!monthName) throw new Error(`"${isoDate}" is not a real calendar date.`);
  return `${day}-${monthName}-${year}`;
}

/** Normalize a Tally date into `YYYY-MM-DD` when the shape is recognized. */
export function fromTallyDate(raw: string | undefined): string | null {
  if (!raw?.trim()) return null;
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(raw.trim());
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  const pretty = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(raw.trim());
  const day = pretty?.[1];
  const monthName = pretty?.[2];
  const year = pretty?.[3];
  if (!day || !monthName || !year) return raw.trim();
  const month = MONTHS.findIndex((name) => name.toLowerCase() === monthName.toLowerCase());
  if (month < 0) return raw.trim();
  return `${year}-${String(month + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
}

export function assertDateRange(fromDate: string, toDate: string): void {
  toTallyDate(fromDate);
  toTallyDate(toDate);
  if (fromDate > toDate) throw new Error(`fromDate ${fromDate} is after toDate ${toDate}.`);
}

/**
 * Parse a Tally amount.
 * A leading minus, `(-)`, parentheses, or a Dr suffix makes the number negative.
 * A Cr suffix keeps it positive. Commas, including Indian grouping, are ignored.
 */
export function parseTallyAmount(raw: string | undefined): number {
  if (raw == null) return 0;
  const original = raw.trim();
  if (!original || original === "-") return 0;

  let sign = 1;
  if (/\bDr\b/i.test(original) || original.includes("(-)") || /^\(.*\)$/.test(original)) sign = -1;

  const numeric = original
    .replace(/\b(Dr|Cr)\b/gi, "")
    .replace("(-)", "")
    .replace(/[(),\s]/g, "");
  const value = Number(numeric);
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return roundMoney(value);
  return roundMoney(sign * value);
}

export function parseTallyMagnitude(raw: string | undefined): number {
  return Math.abs(parseTallyAmount(raw));
}

export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export function isZeroMoney(value: number): boolean {
  return Math.abs(value) < 0.005;
}

/** Credit is positive and debit is negative, matching Tally's signed XML amounts. */
export function signedBalance(single: string | undefined, debit: string | undefined, credit: string | undefined): number {
  if (single != null && single.trim() !== "") return parseTallyAmount(single);
  return roundMoney(parseTallyMagnitude(credit) - parseTallyMagnitude(debit));
}

export function balanceSide(amount: number): "" | "Dr" | "Cr" {
  if (isZeroMoney(amount)) return "";
  return amount < 0 ? "Dr" : "Cr";
}

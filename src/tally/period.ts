import { listCompanies } from "./companies.js";

export interface ClampedPeriod {
  fromDate: string;
  toDate: string;
  warning?: string;
  companyName?: string;
  booksFrom?: string | null;
  endingAt?: string | null;
}

/** Tally drops the XML socket when a report date is past the company period end. */
export async function clampReportPeriod(
  company: string | undefined,
  fromDate: string,
  toDate: string,
): Promise<ClampedPeriod> {
  const companies = await listCompanies();
  const match = company
    ? companies.find((item) => item.name.toLowerCase() === company.toLowerCase())
    : companies[0];
  if (!match) return { fromDate, toDate };

  let nextFrom = fromDate;
  let nextTo = toDate;
  const notes: string[] = [];
  if (match.booksFrom && nextFrom < match.booksFrom) {
    notes.push(`fromDate was moved from ${nextFrom} to the books-from date ${match.booksFrom}`);
    nextFrom = match.booksFrom;
  }
  if (match.endingAt && nextTo > match.endingAt) {
    notes.push(
      `toDate was moved from ${nextTo} to the company period end ${match.endingAt}. Tally closes the XML connection when a report asks for a date after the company period.`,
    );
    nextTo = match.endingAt;
  }
  if (nextFrom > nextTo) {
    throw new Error(
      `After clamping to the company period (${match.booksFrom ?? "?"} to ${match.endingAt ?? "?"}), fromDate ${nextFrom} is after toDate ${nextTo}.`,
    );
  }
  return {
    fromDate: nextFrom,
    toDate: nextTo,
    companyName: match.name,
    booksFrom: match.booksFrom,
    endingAt: match.endingAt,
    ...(notes.length ? { warning: `${notes.join(". ")}.` } : {}),
  };
}

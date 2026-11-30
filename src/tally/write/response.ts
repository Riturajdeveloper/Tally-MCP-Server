import { findTaggedText, parseTallyXml, tallyFailure } from "../parse.js";

export interface ImportStatus {
  created: number;
  altered: number;
  deleted: number;
  combined: number;
  errors: number;
  exceptions: number;
  ignored: number;
  cancelled: number;
  raw: Record<string, string>;
  lineErrors: string[];
  ok: boolean;
  summary: string;
}

/** Parse Tally's import RESPONSE envelope into counts Claude can report. */
export function parseImportResponse(xml: string): ImportStatus {
  const failure = tallyFailure(xml);
  const parsed = parseTallyXml(xml);
  const tags = [
    "CREATED",
    "ALTERED",
    "DELETED",
    "COMBINED",
    "ERRORS",
    "EXCEPTIONS",
    "IGNORED",
    "CANCELLED",
    "LASTVCHID",
  ] as const;
  const raw: Record<string, string> = {};
  for (const tag of tags) {
    const value = findTaggedText(parsed, tag);
    if (value !== undefined) raw[tag.toLowerCase()] = value.trim();
  }

  const created = numberOrZero(raw.created);
  const altered = numberOrZero(raw.altered);
  const deleted = numberOrZero(raw.deleted);
  const combined = numberOrZero(raw.combined);
  const errors = numberOrZero(raw.errors);
  const exceptions = numberOrZero(raw.exceptions);
  const ignored = numberOrZero(raw.ignored);
  const cancelled = numberOrZero(raw.cancelled);
  const lineErrors = collectLineErrors(xml);
  if (failure) lineErrors.unshift(failure);

  const ok = errors === 0 && exceptions === 0 && lineErrors.length === 0;
  const parts = [
    created ? `created ${created}` : "",
    altered ? `altered ${altered}` : "",
    deleted ? `deleted ${deleted}` : "",
    combined ? `combined ${combined}` : "",
    ignored ? `ignored ${ignored}` : "",
    cancelled ? `cancelled ${cancelled}` : "",
    errors ? `errors ${errors}` : "",
    exceptions ? `exceptions ${exceptions}` : "",
  ].filter(Boolean);

  return {
    created,
    altered,
    deleted,
    combined,
    errors,
    exceptions,
    ignored,
    cancelled,
    raw,
    lineErrors,
    ok,
    summary: parts.length > 0 ? parts.join(", ") : ok ? "Tally accepted the import with no row counts." : "Tally reported a problem.",
  };
}

function numberOrZero(value: string | undefined): number {
  if (!value) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function collectLineErrors(xml: string): string[] {
  const matches = xml.matchAll(/<LINEERROR>([\s\S]*?)<\/LINEERROR>/gi);
  const errors: string[] = [];
  for (const match of matches) {
    const text = match[1]?.trim();
    if (text) errors.push(decode(text));
  }
  return errors;
}

function decode(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

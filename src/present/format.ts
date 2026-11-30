export interface PresentColumn {
  key: string;
  label?: string;
}

export interface PresentSeriesPoint {
  label: string;
  value: number;
}

export type ChartKind = "bar" | "pie" | "line";

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value).replace(/\r?\n/g, " ").trim();
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, "\\|");
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

/** Build a Markdown table and a CSV string from row objects. */
export function formatTable(
  rows: Record<string, unknown>[],
  columns?: PresentColumn[],
  title?: string,
): { markdown: string; csv: string; rowCount: number; columnCount: number } {
  if (rows.length === 0) {
    const empty = title ? `# ${title}\n\n_(no rows)_` : "_(no rows)_";
    return { markdown: empty, csv: "", rowCount: 0, columnCount: 0 };
  }

  const keys =
    columns?.map((column) => column.key) ??
    [...new Set(rows.flatMap((row) => Object.keys(row)))].filter((key) => key !== "extra");
  const labels = keys.map((key) => {
    const fromColumn = columns?.find((column) => column.key === key)?.label;
    return fromColumn ?? key;
  });

  const header = `| ${labels.map(escapeMarkdownCell).join(" | ")} |`;
  const divider = `| ${labels.map(() => "---").join(" | ")} |`;
  const body = rows.map((row) => {
    const cells = keys.map((key) => escapeMarkdownCell(cellText(row[key])));
    return `| ${cells.join(" | ")} |`;
  });

  const markdownParts = [];
  if (title) markdownParts.push(`# ${title}`, "");
  markdownParts.push(header, divider, ...body);

  const csvLines = [
    labels.map(escapeCsvCell).join(","),
    ...rows.map((row) => keys.map((key) => escapeCsvCell(cellText(row[key]))).join(",")),
  ];

  return {
    markdown: markdownParts.join("\n"),
    csv: csvLines.join("\n"),
    rowCount: rows.length,
    columnCount: keys.length,
  };
}

function sanitizeMermaidLabel(label: string): string {
  return label.replace(/["\[\];]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40) || "item";
}

/** Build Mermaid + ASCII chart text Claude can paste into the reply. */
export function formatChart(
  series: PresentSeriesPoint[],
  options: { title?: string; chartType?: ChartKind; unit?: string } = {},
): {
  mermaid: string;
  ascii: string;
  markdown: string;
  pointCount: number;
  chartType: ChartKind;
} {
  const chartType = options.chartType ?? "bar";
  const title = options.title?.trim() || "Chart";
  const unit = options.unit?.trim() || "";
  const points = series
    .map((point) => ({
      label: sanitizeMermaidLabel(point.label),
      value: Number.isFinite(point.value) ? point.value : 0,
    }))
    .filter((point) => point.label);

  let mermaid: string;
  if (chartType === "pie") {
    const lines = points.map((point) => `  "${point.label}" : ${Math.abs(point.value)}`);
    mermaid = ["```mermaid", `pie title ${title}`, ...lines, "```"].join("\n");
  } else if (chartType === "line") {
    const labels = points.map((point) => `"${point.label}"`).join(", ");
    const values = points.map((point) => point.value).join(", ");
    mermaid = [
      "```mermaid",
      "xychart-beta",
      `  title "${title}"`,
      `  x-axis [${labels}]`,
      `  y-axis "${unit || "Amount"}"`,
      `  line [${values}]`,
      "```",
    ].join("\n");
  } else {
    const labels = points.map((point) => `"${point.label}"`).join(", ");
    const values = points.map((point) => point.value).join(", ");
    mermaid = [
      "```mermaid",
      "xychart-beta",
      `  title "${title}"`,
      `  x-axis [${labels}]`,
      `  y-axis "${unit || "Amount"}"`,
      `  bar [${values}]`,
      "```",
    ].join("\n");
  }

  const ascii = buildAsciiBars(points, title, unit);
  const markdown = [`## ${title}`, "", mermaid, "", "### ASCII fallback", "", "```", ascii, "```"].join("\n");

  return { mermaid, ascii, markdown, pointCount: points.length, chartType };
}

function buildAsciiBars(
  points: Array<{ label: string; value: number }>,
  title: string,
  unit: string,
): string {
  if (points.length === 0) return `${title}\n(no data)`;
  const maxAbs = Math.max(...points.map((point) => Math.abs(point.value)), 1);
  const labelWidth = Math.min(24, Math.max(...points.map((point) => point.label.length), 4));
  const lines = [`${title}${unit ? ` (${unit})` : ""}`, ""];
  for (const point of points) {
    const width = Math.max(1, Math.round((Math.abs(point.value) / maxAbs) * 40));
    const bar = (point.value < 0 ? "-" : "#").repeat(width);
    const label = point.label.padEnd(labelWidth).slice(0, labelWidth);
    const value = point.value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
    lines.push(`${label} | ${bar} ${value}`);
  }
  return lines.join("\n");
}

/** Pick numeric columns suitable for charts from report-style rows. */
export function seriesFromRows(
  rows: Record<string, unknown>[],
  options: { labelKey?: string; valueKey?: string; limit?: number } = {},
): PresentSeriesPoint[] {
  if (rows.length === 0) return [];
  const labelKey =
    options.labelKey ??
    (["name", "ledgerName", "party", "reference", "label"].find((key) => key in (rows[0] ?? {})) ?? "name");
  const valueKey =
    options.valueKey ??
    (["closingBalance", "amount", "debit", "credit", "openingBalance", "value"].find((key) => key in (rows[0] ?? {})) ??
      "closingBalance");
  const limit = options.limit ?? 15;
  return rows
    .map((row) => ({
      label: cellText(row[labelKey]) || "(blank)",
      value: Number(row[valueKey] ?? 0) || 0,
    }))
    .filter((point) => point.label)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
    .slice(0, limit);
}

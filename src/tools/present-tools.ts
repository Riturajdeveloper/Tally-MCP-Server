import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { formatChart, formatTable, seriesFromRows } from "../present/format.js";

type RunFn = (work: () => Promise<unknown>) => Promise<{ content: { type: "text"; text: string }[]; isError?: true }>;

const rowSchema = z.record(z.string(), z.unknown());

/**
 * Presentation helpers so Claude can paste Markdown tables and Mermaid/ASCII
 * charts when the user asks for a table or graph.
 */
export function registerPresentTools(server: McpServer, run: RunFn): void {
  server.registerTool(
    "present_table",
    {
      title: "Present data as a table",
      description:
        "Turn rows of Tally data into a Markdown table and CSV. Call this after a report/list tool when the user asks for a table, spreadsheet-style view, or tabular format. Paste the markdown field into the reply so the user sees the table.",
      inputSchema: z.object({
        title: z.string().trim().max(200).optional().describe("Optional heading above the table."),
        columns: z
          .array(
            z.object({
              key: z.string().trim().min(1).max(80),
              label: z.string().trim().max(80).optional(),
            }),
          )
          .min(1)
          .max(40)
          .optional()
          .describe("Column order and headings. If omitted, keys from the first rows are used."),
        rows: z.array(rowSchema).min(0).max(5000).describe("Row objects from a previous Tally tool result."),
      }),
    },
    async ({ title, columns, rows }) =>
      run(async () => {
        const table = formatTable(rows as Record<string, unknown>[], columns, title);
        return {
          instruction:
            "Paste the markdown field into your reply so the user sees a table. Offer the csv field if they want to copy into Excel.",
          ...table,
        };
      }),
  );

  server.registerTool(
    "present_chart",
    {
      title: "Present data as a chart",
      description:
        "Turn labeled numeric values into a Mermaid chart (bar, pie, or line) plus an ASCII bar fallback. Call this after a report/list tool when the user asks for a graph, chart, or graphical representation. Paste the markdown field into the reply.",
      inputSchema: z.object({
        title: z.string().trim().max(200).optional(),
        chartType: z.enum(["bar", "pie", "line"]).optional().describe("Defaults to bar."),
        unit: z.string().trim().max(40).optional().describe('Y-axis / value unit, for example "INR".'),
        series: z
          .array(
            z.object({
              label: z.string().trim().min(1).max(120),
              value: z.number(),
            }),
          )
          .min(1)
          .max(40)
          .describe("Points to plot. Prefer top 10–15 by absolute value for readability."),
      }),
    },
    async ({ title, chartType, unit, series }) =>
      run(async () => {
        const chart = formatChart(series, { title, chartType, unit });
        return {
          instruction:
            "Paste the markdown field into your reply. Claude Desktop and many chats render the Mermaid block as a chart; the ASCII block is the fallback.",
          ...chart,
        };
      }),
  );

  server.registerTool(
    "present_data",
    {
      title: "Present Tally rows as table and/or chart",
      description:
        "One-shot helper: take rows from a Tally report/list and return a Markdown table and/or a chart. Use when the user asks for both a table and a graph, or when you want Claude to format fetched Tally data for display.",
      inputSchema: z.object({
        title: z.string().trim().max(200).optional(),
        format: z
          .enum(["table", "chart", "both"])
          .default("both")
          .describe("table = Markdown/CSV only, chart = graph only, both = table + graph."),
        chartType: z.enum(["bar", "pie", "line"]).optional(),
        unit: z.string().trim().max(40).optional(),
        labelKey: z.string().trim().max(80).optional().describe('Row field for chart labels. Default tries "name".'),
        valueKey: z
          .string()
          .trim()
          .max(80)
          .optional()
          .describe('Row field for chart values. Default tries "closingBalance" then "amount".'),
        columns: z
          .array(
            z.object({
              key: z.string().trim().min(1).max(80),
              label: z.string().trim().max(80).optional(),
            }),
          )
          .min(1)
          .max(40)
          .optional(),
        chartLimit: z.number().int().min(1).max(40).optional().describe("Max chart points. Default 12."),
        rows: z.array(rowSchema).min(0).max(5000),
      }),
    },
    async ({ title, format, chartType, unit, labelKey, valueKey, columns, chartLimit, rows }) =>
      run(async () => {
        const typedRows = rows as Record<string, unknown>[];
        const wantTable = format === "table" || format === "both";
        const wantChart = format === "chart" || format === "both";
        const table = wantTable ? formatTable(typedRows, columns, title) : undefined;
        const series = wantChart
          ? seriesFromRows(typedRows, { labelKey, valueKey, limit: chartLimit ?? 12 })
          : [];
        const chart =
          wantChart && series.length
            ? formatChart(series, { title: title ? `${title} (chart)` : "Chart", chartType, unit })
            : wantChart
              ? {
                  mermaid: "",
                  ascii: "no numeric series found",
                  markdown: "_(no chartable values)_",
                  pointCount: 0,
                  chartType: chartType ?? "bar",
                }
              : undefined;

        const replyParts: string[] = [];
        if (table?.markdown) replyParts.push(table.markdown);
        if (chart?.markdown) replyParts.push(chart.markdown);

        return {
          instruction:
            "Paste replyMarkdown into your answer so the user sees the table and/or chart. Prefer this after get_trial_balance, get_balance_sheet, get_profit_loss, get_stock_summary, list_ledgers, or list_vouchers when the user asks for a table or graph.",
          replyMarkdown: replyParts.join("\n\n"),
          ...(table ? { table } : {}),
          ...(chart ? { chart } : {}),
        };
      }),
  );
}

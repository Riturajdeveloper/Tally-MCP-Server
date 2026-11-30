import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import {
  isTrialBalanceColumn,
  normalizeColumns,
  type TrialBalanceColumnId,
  type TrialBalanceLayout,
} from "./settings.js";

export interface SavedTrialBalanceConfig extends TrialBalanceLayout {
  name: string;
  updatedAt: string;
}

interface ConfigFile {
  version: 1;
  trialBalance: Record<string, StoredLayout>;
}

interface StoredLayout {
  columns: TrialBalanceColumnId[];
  hideZero: boolean;
  group?: string;
  updatedAt: string;
}

export function configFilePath(): string {
  const directory = process.env.TALLY_MCP_CONFIG_DIR?.trim() || join(homedir(), ".tallyprime-mcp");
  return join(directory, "report-configs.json");
}

export async function listTrialBalanceConfigs(): Promise<SavedTrialBalanceConfig[]> {
  const file = await readConfig();
  return Object.entries(file.trialBalance)
    .map(([name, layout]) => toSaved(name, layout))
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
}

export async function getTrialBalanceConfig(name: string): Promise<SavedTrialBalanceConfig | undefined> {
  const file = await readConfig();
  const layout = file.trialBalance[name];
  return layout ? toSaved(name, layout) : undefined;
}

export async function saveTrialBalanceConfig(config: SavedTrialBalanceConfig): Promise<SavedTrialBalanceConfig> {
  const file = await readConfig();
  const stored: StoredLayout = {
    columns: normalizeColumns(config.columns),
    hideZero: config.hideZero,
    updatedAt: config.updatedAt,
    ...(config.group ? { group: config.group } : {}),
  };
  file.trialBalance[config.name] = stored;
  await writeConfig(file);
  return toSaved(config.name, stored);
}

export async function deleteTrialBalanceConfig(name: string): Promise<boolean> {
  const file = await readConfig();
  if (!file.trialBalance[name]) return false;
  delete file.trialBalance[name];
  await writeConfig(file);
  return true;
}

async function readConfig(): Promise<ConfigFile> {
  const path = configFilePath();
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyConfig();
    throw error;
  }
  if (!text.trim()) return emptyConfig();

  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error(`Saved report layouts at ${path} are not valid JSON.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Saved report layouts at ${path} are not a JSON object.`);
  }
  const trialBalance = (parsed as { trialBalance?: unknown }).trialBalance;
  if (trialBalance === undefined) return emptyConfig();
  if (!trialBalance || typeof trialBalance !== "object" || Array.isArray(trialBalance)) {
    throw new Error(`Saved report layouts at ${path} do not contain a trialBalance object.`);
  }

  const configs: Record<string, StoredLayout> = {};
  for (const [name, value] of Object.entries(trialBalance)) {
    const layout = parseStoredLayout(value, name, path);
    if (layout) configs[name] = layout;
  }
  return { version: 1, trialBalance: configs };
}

async function writeConfig(file: ConfigFile): Promise<void> {
  const path = configFilePath();
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  try {
    await copyFile(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function parseStoredLayout(value: unknown, name: string, path: string): StoredLayout | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Saved layout "${name}" in ${path} is not an object.`);
  }
  const record = value as { columns?: unknown; hideZero?: unknown; group?: unknown; updatedAt?: unknown };
  if (!Array.isArray(record.columns)) throw new Error(`Saved layout "${name}" in ${path} has no columns array.`);
  const columns = record.columns.filter((column): column is TrialBalanceColumnId => typeof column === "string" && isTrialBalanceColumn(column));
  if (columns.length === 0) throw new Error(`Saved layout "${name}" in ${path} has no recognized columns.`);
  return {
    columns: normalizeColumns(columns),
    hideZero: record.hideZero === true,
    ...(typeof record.group === "string" && record.group.trim() ? { group: record.group.trim() } : {}),
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : "",
  };
}

function toSaved(name: string, layout: StoredLayout): SavedTrialBalanceConfig {
  return {
    name,
    columns: layout.columns,
    hideZero: layout.hideZero,
    updatedAt: layout.updatedAt,
    ...(layout.group ? { group: layout.group } : {}),
  };
}

function emptyConfig(): ConfigFile {
  return { version: 1, trialBalance: {} };
}

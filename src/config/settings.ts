export const TRIAL_BALANCE_COLUMN_IDS = [
  "name",
  "parent",
  "opening_balance",
  "opening_side",
  "debit",
  "credit",
  "closing_balance",
  "closing_side",
] as const;

export type TrialBalanceColumnId = (typeof TRIAL_BALANCE_COLUMN_IDS)[number];

export interface TrialBalanceColumn {
  id: TrialBalanceColumnId;
  label: string;
  description: string;
}

export const TRIAL_BALANCE_COLUMNS: readonly TrialBalanceColumn[] = [
  { id: "name", label: "Ledger", description: "Ledger name as stored in Tally." },
  { id: "parent", label: "Group", description: "Immediate parent group of the ledger." },
  {
    id: "opening_balance",
    label: "Opening balance",
    description: "Signed opening balance. A negative number is debit and a positive number is credit.",
  },
  { id: "opening_side", label: "Opening Dr/Cr", description: "Dr or Cr for the opening balance. Blank when the balance is zero." },
  { id: "debit", label: "Debit", description: "Debit total for the selected period, as a positive number." },
  { id: "credit", label: "Credit", description: "Credit total for the selected period, as a positive number." },
  {
    id: "closing_balance",
    label: "Closing balance",
    description: "Signed closing balance. A negative number is debit and a positive number is credit.",
  },
  { id: "closing_side", label: "Closing Dr/Cr", description: "Dr or Cr for the closing balance. Blank when the balance is zero." },
];

export interface TrialBalanceLayout {
  columns: TrialBalanceColumnId[];
  hideZero: boolean;
  group?: string;
}

export const BUILTIN_TRIAL_BALANCE: TrialBalanceLayout = {
  columns: ["name", "parent", "opening_balance", "debit", "credit", "closing_balance"],
  hideZero: false,
};

const COLUMN_SET = new Set<string>(TRIAL_BALANCE_COLUMN_IDS);

export function isTrialBalanceColumn(value: string): value is TrialBalanceColumnId {
  return COLUMN_SET.has(value);
}

/** The ledger name stays in every layout so each amount row can be identified. */
export function normalizeColumns(columns: readonly string[]): TrialBalanceColumnId[] {
  const unique: TrialBalanceColumnId[] = [];
  for (const column of columns) {
    if (!isTrialBalanceColumn(column) || unique.includes(column)) continue;
    unique.push(column);
  }
  if (!unique.includes("name")) unique.unshift("name");
  return unique;
}

export interface TrialBalanceOverrides {
  columns?: readonly TrialBalanceColumnId[];
  hideZero?: boolean;
  group?: string;
}

/**
 * Prompt arguments replace the saved layout, and the saved layout replaces the built-in columns.
 * A blank group clears a group stored in the saved layout.
 */
export function resolveTrialBalanceLayout(saved: TrialBalanceLayout | undefined, overrides: TrialBalanceOverrides): TrialBalanceLayout {
  const base = saved ?? BUILTIN_TRIAL_BALANCE;
  const group = overrides.group !== undefined ? blankToUndefined(overrides.group) : base.group;
  return {
    columns: normalizeColumns(overrides.columns ?? base.columns),
    hideZero: overrides.hideZero ?? base.hideZero,
    ...(group ? { group } : {}),
  };
}

function blankToUndefined(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

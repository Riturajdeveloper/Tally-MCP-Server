export class WriteBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WriteBlockedError";
  }
}

/** When BLOCK_WRITE=1, create/update/delete tools refuse before they touch Tally. */
export function assertWritesAllowed(): void {
  if ((process.env.BLOCK_WRITE || "0").trim() === "1") {
    throw new WriteBlockedError(
      "Write tools are blocked by BLOCK_WRITE=1. Remove that setting to create, update, or delete in Tally.",
    );
  }
}

/**
 * Mutating tools require confirm=true.
 * Without it they return a preview and do not post XML to Tally.
 */
export function requireConfirm(confirm: boolean | undefined, preview: unknown): { deferred: true; preview: unknown } | null {
  assertWritesAllowed();
  if (confirm === true) return null;
  return {
    deferred: true,
    preview: {
      status: "confirmation_required",
      message:
        "No change was sent to Tally. Review the preview, then call the same tool again with confirm set to true.",
      ...asRecord(preview),
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return { details: value };
}

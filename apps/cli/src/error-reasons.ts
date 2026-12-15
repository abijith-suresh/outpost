import type { CliErrorCode, JsonErrorEnvelope } from "./types.js";

export const ERROR_REASONS = [
  "lock-held",
  "dirty-worktree",
  "repo-missing",
  "repo-exists",
  "repo-in-use",
  "ambiguous-remote",
  "workspace-missing",
  "workspace-exists",
  "branch-exists",
  "fetch-failed",
  "base-missing",
  "unsupported-state",
  "invalid-arguments",
  "invalid-state",
  "operation-failed",
] as const;
export type ErrorReason = (typeof ERROR_REASONS)[number];
export type ErrorDetails = { reason: ErrorReason; retryable: boolean; action: string };

const RECOVERY: Record<ErrorReason, readonly [boolean, string]> = {
  "lock-held": [
    true,
    "Wait for the other Outpost operation to finish. After a crash, inspect the lock owner reported by outpost doctor before removing the lock file.",
  ],
  "dirty-worktree": [
    false,
    "Commit, stash or copy the reported work. Only after the user approves discarding it, retry with --force.",
  ],
  "repo-missing": [false, "Run outpost repo list and use a registered repository id."],
  "repo-exists": [
    false,
    "Run outpost repo list. Reuse the registered id, or pass a different --id.",
  ],
  "repo-in-use": [false, "Remove the workspaces that use this repository before unregistering it."],
  "ambiguous-remote": [false, "Pass --remote <name> to choose one of the clone's remotes."],
  "workspace-missing": [false, "Run outpost list and use an existing ticket."],
  "workspace-exists": [
    false,
    "Run outpost status <ticket> to resume the existing workspace, or choose another ticket.",
  ],
  "branch-exists": [
    false,
    "Choose another branch with --branch or --type. Outpost never resets or attaches existing branches.",
  ],
  "fetch-failed": [
    true,
    "Check the network and remote access, then retry. Use --offline only to deliberately start from cached refs.",
  ],
  "base-missing": [
    false,
    "Check the base branch name. Offline creation needs a base fetched by an earlier online create.",
  ],
  "unsupported-state": [
    false,
    "Outpost left this data untouched. Finish it with the release that created it, or move it aside and start a new Outpost home.",
  ],
  "invalid-arguments": [
    false,
    "Run outpost describe <command> --json or outpost help <command> and correct the arguments.",
  ],
  "invalid-state": [
    false,
    "Run outpost doctor --json and inspect the reported paths and Git state before retrying.",
  ],
  "operation-failed": [
    false,
    "Inspect the message and outpost status before retrying; Outpost does not repair state automatically.",
  ],
};

export function reasonDetails(reason: ErrorReason): ErrorDetails {
  const [retryable, action] = RECOVERY[reason];
  return { reason, retryable, action };
}

/** The stable reason an error carries, if any. Never classifies message text. */
export function errorReason(error: unknown): ErrorReason | undefined {
  return typeof error === "object" &&
    error !== null &&
    "reason" in error &&
    ERROR_REASONS.includes(error.reason as ErrorReason)
    ? (error.reason as ErrorReason)
    : undefined;
}

/** A non-empty error message, truncated to `limit` characters. */
export function errorMessage(error: unknown, limit: number): string | undefined {
  return typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message
    ? error.message.slice(0, limit)
    : undefined;
}

/** Preserve structured domain information across error wrappers. Never classify message text. */
export function domainDetails(
  error: unknown,
  fallback: ErrorReason = "invalid-state"
): ErrorDetails {
  const reason = errorReason(error);
  if (reason !== undefined && typeof error === "object" && error !== null) {
    const defaults = reasonDetails(reason);
    return {
      ...defaults,
      ...("retryable" in error && typeof error.retryable === "boolean"
        ? { retryable: error.retryable }
        : {}),
      ...("action" in error && typeof error.action === "string" ? { action: error.action } : {}),
    };
  }
  return reasonDetails(fallback);
}

/** What a failed command prints: the JSON error envelope, or the bare message for people. */
export function formatFailure(
  command: string | null,
  code: CliErrorCode,
  details: ErrorDetails,
  message: string,
  asJson: boolean
): string {
  if (!asJson) return message;
  const envelope: JsonErrorEnvelope = {
    ok: false,
    command,
    error: { ...details, code, message },
    exitCode: 1,
  };
  return JSON.stringify(envelope, null, 2);
}

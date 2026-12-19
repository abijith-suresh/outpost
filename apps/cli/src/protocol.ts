/**
 * The contract between the Outpost daemon and its clients (the CLI and the browser UI).
 * Every operation is `POST /api/v1/<name with "/" for spaces>` with a JSON `Request` body and a
 * JSON `Reply`. This module stays free of runtime dependencies so every client can import it.
 */
export type Changes = {
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
  ignored: number;
};
export type MemberState = "pending" | "active" | "retained";
export type AgentsState = "missing" | "generated" | "modified";

export type Repository = {
  id: string;
  /** Credential-free fetch URL. */
  remoteUrl: string;
  /** Absent follows the remote HEAD. */
  baseBranch?: string;
  tags: readonly string[];
  addedAt: string;
  store: { path: string; initialized: boolean };
};

export type ListedWorkspace =
  | {
      ticket: string;
      state: "recorded";
      path: string;
      branch: string;
      createdAt: string;
      members: ReadonlyArray<{ id: string; state: MemberState; base: string }>;
    }
  | { ticket: string; state: "invalid"; reason: ErrorReason; message: string };

export type BlockerCode =
  | "unconfirmed"
  | "missing"
  | "foreign"
  | "unknown"
  | "detached"
  | "wrong-branch"
  | "worktree-removed"
  | "untrusted";

export type StatusMember = {
  id: string;
  state: MemberState;
  path: string;
  store: string;
  worktree: "present" | "missing" | "foreign" | "unknown" | "none";
  locked: boolean;
  expectedBranch: string;
  branch: string | null;
  head: string | null;
  branchTip: string | null;
  base: { branch: string; commit: string };
  changes: Changes | null;
  blockers: ReadonlyArray<{ code: BlockerCode; message: string }>;
};

export type RemoveBlocker = {
  member: string | null;
  code:
    | "dirty"
    | "agents-modified"
    | "foreign"
    | "locked"
    | "unknown"
    | "unconfirmed"
    | "detached"
    | "wrong-branch"
    | "untrusted"
    | "changed";
  message: string;
};

export type RemovedMember = {
  id: string;
  path: string;
  store: string;
  worktree: "removed" | "would-remove" | "absent" | "kept";
  changes: Changes | null;
  branch: {
    name: string;
    tip: string | null;
    base: string;
    outcome: "deleted" | "would-delete" | "verify-on-removal" | "kept" | "missing";
    reason?:
      | "merged"
      | "approved"
      | "not-merged"
      | "offline"
      | "fetch-failed"
      | "target-missing"
      | "checked-out"
      | "approval-stale"
      | "pending"
      | "symbolic-ref";
  };
};

/** What a create or a guidance preview selects. At least one of `repos` and `tags` is non-empty. */
export type Selection = {
  ticket: string;
  repos: readonly string[];
  /** Selects repositories carrying every tag, narrowing `repos` when both are given. */
  tags: readonly string[];
  type?: string;
  branch?: string;
  base?: string;
};

/** Every operation's input and result. An operation is named after its CLI command. */
export type Operations = {
  create: {
    input: Selection & { offline: boolean; dryRun: boolean };
    data: {
      ticket: string;
      path: string;
      branch: string;
      dryRun: boolean;
      offline: boolean;
      members: ReadonlyArray<{
        id: string;
        path: string;
        branch: string;
        base: string;
        baseCommit: string | null;
        fetched: boolean;
      }>;
    };
  };
  status: {
    input: { ticket: string };
    data: {
      ticket: string;
      path: string;
      branch: string;
      createdAt: string;
      ready: boolean;
      agents: AgentsState;
      members: readonly StatusMember[];
    };
  };
  list: { input: Empty; data: { workspaces: readonly ListedWorkspace[] } };
  remove: {
    input: {
      ticket: string;
      dryRun: boolean;
      force: boolean;
      offline: boolean;
      /** Approved branch deletions: repository id to the exact tip the user approved. */
      discard: Readonly<Record<string, string>>;
    };
    data: {
      ticket: string;
      path: string;
      dryRun: boolean;
      status: "preview" | "blocked" | "removed" | "partial";
      blockers: readonly RemoveBlocker[];
      members: readonly RemovedMember[];
      agents: AgentsState;
      leftovers: readonly string[];
      manifest: "deleted" | "kept";
    };
  };
  "repo add": {
    /** `source` is a URL or the absolute path of an existing clone. */
    input: {
      source: string;
      id?: string;
      remote?: string;
      base?: string;
      tags: readonly string[];
      dryRun: boolean;
    };
    data: {
      action: "registered" | "already-registered";
      dryRun: boolean;
      source: { kind: "url" } | { kind: "clone"; remote: string };
      repository: Repository;
    };
  };
  "repo list": {
    input: { tags: readonly string[] };
    data: { repositories: readonly Repository[] };
  };
  "repo set": {
    input: {
      id: string;
      /** null clears the default, so the repository follows the remote HEAD again. */
      base?: string | null;
      addTags: readonly string[];
      removeTags: readonly string[];
    };
    data: { repository: Repository };
  };
  "repo remove": {
    input: { id: string; dryRun: boolean };
    data: { repository: Repository; dryRun: boolean };
  };
  /** Reads a remote's live branches for the UI's base picker. Never cached. */
  "repo branches": {
    input: { id: string } | { source: string; remote?: string };
    data: { branches: readonly string[]; head: string | null; truncated: boolean };
  };
  "config show": {
    input: Empty;
    data: {
      version: number;
      worktreesRoot: string;
      trustedWorktreesRoots: readonly string[];
      extraInstructions: string;
      home: string;
      initialized: boolean;
      configFile: string;
      registryFile: string;
    };
  };
  "config set": {
    input: { worktreesRoot: string };
    data: { worktreesRoot: string; trustedWorktreesRoots: readonly string[] };
  };
  /** An empty text clears the extra instructions. */
  "guidance set": { input: { text: string }; data: { bytes: number } };
  "guidance preview": {
    input: Selection;
    data: { ticket: string; branch: string; content: string };
  };
  doctor: {
    input: Empty;
    data: {
      status: "ok" | "degraded" | "unsupported" | "error";
      home: string;
      configFile: string;
      registryFile: string;
      initialized: boolean;
      git: string | null;
      lock: { path: string; owner: string } | null;
      worktreesRoot?: string;
      problems: ReadonlyArray<{ reason: ErrorReason; message: string }>;
      repositories: ReadonlyArray<{
        id: string;
        store: string;
        state: "ready" | "absent" | "invalid";
        message?: string;
      }>;
      workspaces: ReadonlyArray<{ ticket: string; reason: ErrorReason; message: string }>;
    };
  };
};
export type OperationName = keyof Operations;
export type Input<Name extends OperationName> = Operations[Name]["input"];
export type Data<Name extends OperationName> = Operations[Name]["data"];
type Empty = Record<string, never>;

/** `environment` is the caller's, so Git sees the caller's SSH agent, proxy and credentials. */
export type Request<Name extends OperationName = OperationName> = {
  input: Input<Name>;
  /** Sent by the CLI only. The browser's operations run with the daemon's own environment. */
  environment?: Readonly<Record<string, string>>;
};
export type Reply<T> = { ok: true; data: T } | { ok: false; error: OutpostFailure };

/** `reason` is the stable contract; `message` is for people. */
export type OutpostFailure = {
  reason: ErrorReason;
  message: string;
  retryable: boolean;
  action: string;
};

/** Whether a retry can succeed unchanged, and what to do next. */
export const RECOVERY = {
  "lock-held": [
    true,
    "Wait for the other Outpost operation to finish. After a crash, inspect the lock owner reported by outpost doctor before removing the lock file.",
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
  "invalid-arguments": [false, "Run outpost help <command> and correct the command."],
  "invalid-state": [false, "Preserve existing files and run outpost doctor."],
  "operation-failed": [
    false,
    "Preserve existing files and run outpost status <ticket> or outpost doctor.",
  ],
  "daemon-unavailable": [
    true,
    "Run outpost daemon run in a terminal to see why the background process cannot start.",
  ],
  interrupted: [
    false,
    "The outcome is unknown. Run outpost status <ticket> or outpost list before retrying.",
  ],
  unauthorized: [false, "Run outpost ui for a new private link."],
} as const satisfies Record<string, readonly [retryable: boolean, action: string]>;
export type ErrorReason = keyof typeof RECOVERY;

export function failure(reason: ErrorReason, message: string, action?: string): OutpostFailure {
  const [retryable, fallback] = RECOVERY[reason];
  return { reason, message, retryable, action: action ?? fallback };
}

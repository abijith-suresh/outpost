/**
 * The contract between the Outpost daemon and its clients (the CLI and the browser manager).
 * Every operation is `POST /api/v1/<name with "/" for spaces>` with a JSON body
 * `{ input, environment? }` and a JSON `Reply`. Only the CLI may send its environment, so that Git
 * sees the caller's SSH agent, proxy and credentials. This module stays free of runtime dependencies so every client can import it.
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
  /** Absent uses the remote's default branch. */
  baseBranch?: string;
  /** The remote's default branch as last seen when adding or fetching. Display only. */
  defaultBranch?: string;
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
  | "untrusted"
  | "locked";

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
  /** Commits on the branch since its starting commit, counted locally. */
  commits: number | null;
  changes: Changes | null;
  blockers: ReadonlyArray<{ code: BlockerCode; message: string }>;
};

export type RemoveBlocker = {
  member: string | null;
  code:
    | "dirty"
    | "agents-modified"
    | "missing"
    | "foreign"
    | "locked"
    | "unknown"
    | "unconfirmed"
    | "detached"
    | "wrong-branch"
    | "untrusted"
    | "in-use"
    | "changed";
  message: string;
  /** Whether the user's approval (`force`) overrides it. Never true for locked, foreign or unconfirmed. */
  overridable: boolean;
  /** For `dirty`: what removal would delete. */
  files?: ChangedFiles;
};

/** Up to 20 names of each kind, with totals. Ignored files are only counted. */
export type ChangedFiles = {
  /** Tracked files with staged, unstaged or conflicting changes. */
  modified: readonly string[];
  untracked: readonly string[];
  modifiedCount: number;
  untrackedCount: number;
  ignoredCount: number;
  /** Submodules that may hold commits only this checkout has. */
  submodules: boolean;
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
    /** Whether the tip is in the base as last fetched. Removal fetches the base again to decide. */
    merged: boolean | null;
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
    input: Selection & {
      offline: boolean;
      dryRun: boolean;
      /** A base per repository id, overriding `base` for that repository. */
      bases?: Readonly<Record<string, string>>;
    };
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
        /** null in an online dry run when the remote's default branch was never seen. */
        base: string | null;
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
      /** The `fingerprint` of the reviewed dry run. Removal refuses if the workspace changed since. */
      expect?: string;
    };
    data: {
      ticket: string;
      path: string;
      dryRun: boolean;
      /** Identifies the inspected state, to pass back as `expect`. Set by dry runs. */
      fingerprint?: string;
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
      /** Skips checking the remote, so its default branch stays unknown until the first fetch. */
      offline?: boolean;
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
      /** null clears the base, so the repository uses the remote's default branch again. */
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
  "config list": {
    input: Empty;
    data: {
      version: number;
      worktreesRoot: string;
      trustedWorktreesRoots: readonly string[];
      guidance: string;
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
  /** An empty text clears the guidance. */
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

/** Browser-only endpoints outside `Operations`. Their body is the input itself, not `{ input }`. */
export type BrowserEndpoints = {
  /** Trades a private link's single-use proof for a bearer that lasts until Outpost stops. */
  pair: { input: { proof: string }; data: { bearer: string } };
  session: { input: Empty; data: { version: string; userHome: string } };
  /** Sent by a visible tab so Outpost does not stop while someone is looking. */
  heartbeat: { input: Empty; data: null };
};
export type Input<Name extends OperationName> = Operations[Name]["input"];
export type Data<Name extends OperationName> = Operations[Name]["data"];
type Empty = Record<string, never>;

export type Reply<T> = { ok: true; data: T } | { ok: false; error: OutpostFailure };

/** `reason` is the stable contract; `message` is for people. */
export type OutpostFailure = {
  reason: ErrorReason;
  message: string;
  retryable: boolean;
  action: string;
  /** `ambiguous-remote`: the clone's remote names, to choose one with `--remote`. */
  remotes?: readonly string[];
};

/** Structured facts a failure carries next to its message. */
export type FailureDetails = Pick<OutpostFailure, "remotes">;

/** Whether a retry can succeed unchanged, and what to do next. */
export const RECOVERY = {
  "lock-held": [true, "Wait for the other operation to finish, then retry."],
  "repo-missing": [false, "Run outpost repo list to see repository IDs."],
  "repo-exists": [false, "Run outpost repo list to see repositories."],
  "repo-in-use": [false, "Remove those workspaces first."],
  "ambiguous-remote": [false, "Pass --remote with one of the clone's remotes."],
  "workspace-missing": [false, "Run outpost list to see workspaces."],
  "workspace-exists": [false, "Choose another ticket."],
  "workspace-changed": [false, "Review the workspace again, then retry."],
  "branch-exists": [false, "Choose another name with --branch, or another prefix with --type."],
  "fetch-failed": [true, "Check the URL, network and access, then retry."],
  "base-missing": [false, "Check the branch name."],
  "unsupported-state": [
    false,
    "Use the Outpost version that made it, or set OUTPOST_HOME to a new folder and add your repositories again.",
  ],
  "invalid-arguments": [false, "Run outpost help to see usage."],
  "invalid-state": [false, "Don't delete anything yet; run outpost doctor."],
  "operation-failed": [false, "Run outpost doctor to check for problems."],
  "daemon-unavailable": [true, "Run outpost daemon run to see why Outpost can't start."],
  interrupted: [false, "Run outpost list to see what changed, then retry."],
  unauthorized: [false, "Run outpost ui for a new private link."],
} as const satisfies Record<string, readonly [retryable: boolean, action: string]>;
export type ErrorReason = keyof typeof RECOVERY;

export function failure(
  reason: ErrorReason,
  message: string,
  action?: string,
  details?: FailureDetails
): OutpostFailure {
  const [retryable, fallback] = RECOVERY[reason];
  return { reason, message, retryable, action: action ?? fallback, ...details };
}

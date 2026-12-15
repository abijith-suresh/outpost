export type Repository = {
  handle: string;
  id: string;
  remoteUrl: string;
  /** null follows the remote HEAD. */
  baseBranch: string | null;
  tags: string[];
  addedAt: string;
  storeInitialized: boolean;
};
export type MemberState = "pending" | "active" | "retained";
export type Workspace =
  | {
      handle: string;
      ticket: string;
      state: "recorded";
      branch: string;
      createdAt: string;
      path: string;
      members: Array<{ id: string; state: MemberState; base: string }>;
    }
  | { handle: string; ticket: string; state: "invalid"; message: string };
export type RecordedWorkspace = Extract<Workspace, { state: "recorded" }>;
export type Snapshot = {
  revision: string;
  observedAt: string;
  state: "ok" | "uninitialized" | "invalid";
  notice?: string;
  repositories: Repository[];
  workspaces: Workspace[];
  nextCursor: string | null;
};
/** A remote's live branches for the base picker. Never cached by the manager. */
export type BranchListing = { branches: string[]; head: string | null; truncated: boolean };
/** A remote not registered yet (as typed in Add), or a registered repository. */
export type BranchQuery = { source: string; remote?: string } | { handle: string };
export type Settings = { revision: string; worktreesRoot: string; extraInstructions: string };
export type OperationInput =
  | {
      kind: "add-repository";
      source: string;
      id?: string;
      remote?: string;
      base?: string;
      tags: string[];
    }
  | {
      kind: "set-repository";
      handle: string;
      base?: string;
      clearBase: boolean;
      add: string[];
      remove: string[];
    }
  | { kind: "unregister"; handle: string }
  | {
      kind: "create-workspace";
      ticket: string;
      selection: { handles: string[]; tags: string[] };
      type?: string;
      branch?: string;
      base?: string;
      offline: boolean;
    }
  | { kind: "inspect-workspace"; handle: string }
  | { kind: "set-future-root"; absolutePath: string }
  | { kind: "set-instructions"; text: string }
  | { kind: "clear-instructions" };
export type StatusMember = {
  id: string;
  state: MemberState;
  worktree: "present" | "missing" | "foreign" | "unknown" | "none";
  branch: string | null;
  expectedBranch: string;
  changes: {
    staged: number;
    unstaged: number;
    untracked: number;
    conflicted: number;
    ignored: number;
  } | null;
  blockers: Array<{ code: string; message: string }>;
};
export type WorkspaceStatus = {
  kind: "workspace-status";
  checkedAt: string;
  ticket: string;
  branch: string;
  ready: boolean;
  agents: "missing" | "generated" | "modified";
  members: StatusMember[];
};
export type Operation = {
  id: string;
  state: "submitting" | "accepted" | "running" | "draining" | "succeeded" | "failed" | "unknown";
  message?: string;
  reason?: string;
  result?:
    | { kind: "workspace-created"; ticket: string; branch: string; memberCount: number }
    | WorkspaceStatus;
};
type Envelope<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
export class ApiError extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message);
  }
}
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Request failed.";
}
export class UnknownOperationFailure extends Error {
  constructor(readonly requestId: string) {
    super("Response lost. Check this operation outcome before taking another action.");
  }
}
let bearer = "";
let sessionExpired: (() => void) | undefined;
/** Registers the one handler told when the manager ends this page's session. */
export function onSessionExpired(handler: () => void) {
  sessionExpired = handler;
}
export function consumeProof(): string | null {
  const p = new URLSearchParams(location.hash.slice(1)).get("pair");
  history.replaceState(null, "", location.pathname + location.search);
  return p;
}
async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
  extraHeaders?: Record<string, string>
): Promise<T> {
  const headers: Record<string, string> = { "X-Outpost-Manager": "1" };
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  if (method === "POST") headers["Content-Type"] = "application/json";
  if (extraHeaders) Object.assign(headers, extraHeaders);
  const response = await fetch(`/api/v1${path}`, {
    method,
    headers,
    body: method === "POST" ? JSON.stringify(body) : undefined,
    signal,
    cache: "no-store",
  });
  const envelope = (await response.json()) as Envelope<T>;
  if (!envelope.ok) {
    if (envelope.error.code === "session-expired") {
      bearer = "";
      sessionExpired?.();
    }
    throw new ApiError(envelope.error.code, envelope.error.message);
  }
  return envelope.data;
}
export async function pair(proof: string) {
  const result = await request<{ bearer: string; expiresAt: string }>("/pair", "POST", { proof });
  bearer = result.bearer;
  return result;
}
export const api = {
  snapshot: (section: "repositories" | "workspaces", cursor?: string, signal?: AbortSignal) =>
    request<Snapshot>(
      `/snapshot?section=${section}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      "GET",
      undefined,
      signal
    ),
  settings: () => request<Settings>("/settings"),
  remoteBranches: (query: BranchQuery, signal?: AbortSignal) =>
    request<BranchListing>("/remote-branches", "POST", query, signal),
  submit: async (revision: string, operation: OperationInput, requestId: string) => {
    try {
      return await request<Operation>(
        "/operations",
        "POST",
        { requestId, revision, operation },
        // The server requires this header to accept a set-instructions operation.
        undefined,
        operation.kind === "set-instructions" ? { "X-Outpost-Body": "instructions" } : undefined
      );
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new UnknownOperationFailure(requestId);
    }
  },
  operation: (id: string) => request<Operation>(`/operations/${encodeURIComponent(id)}`),
  cancel: (id: string) =>
    request<Operation>(`/operations/${encodeURIComponent(id)}/cancel`, "POST", {}),
  stop: () => request<void>("/stop", "POST", {}),
};

/**
 * Fetches successive snapshot pages and merges them into one snapshot.
 *
 * With `stable`, a later page from a different revision, or a merged list over `maxItems`,
 * is rejected instead of merged: callers acting on the whole list (the create-workspace
 * picker) must not see a list that changed while it was being fetched.
 */
export async function fetchSnapshotPages(
  section: "repositories" | "workspaces",
  options: {
    cursor?: string;
    maxPages?: number;
    signal?: AbortSignal;
    stable?: { maxItems: number; message: string };
  } = {}
): Promise<Snapshot> {
  let merged = await api.snapshot(section, options.cursor, options.signal);
  const revision = merged.revision;
  const maxPages = options.maxPages ?? Number.POSITIVE_INFINITY;
  for (let page = 1; page < maxPages && merged.nextCursor; page++) {
    const next = await api.snapshot(section, merged.nextCursor, options.signal);
    const repositories = [...merged.repositories, ...next.repositories];
    const workspaces = [...merged.workspaces, ...next.workspaces];
    if (
      options.stable &&
      (next.revision !== revision ||
        repositories.length + workspaces.length > options.stable.maxItems)
    )
      throw new Error(options.stable.message);
    merged = { ...next, repositories, workspaces };
  }
  return merged;
}

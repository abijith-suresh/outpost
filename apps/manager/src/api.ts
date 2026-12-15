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
export class UnknownOperationFailure extends Error {
  constructor(readonly requestId: string) {
    super("Response lost. Check this operation outcome before taking another action.");
  }
}
let bearer = "";
export function consumeProof(): string | null {
  const p = new URLSearchParams(location.hash.slice(1)).get("pair");
  history.replaceState(null, "", location.pathname + location.search);
  return p;
}
function forgetSession() {
  bearer = "";
}
async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal
): Promise<T> {
  const headers: Record<string, string> = { "X-Outpost-Manager": "1" };
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  if (method === "POST") headers["Content-Type"] = "application/json";
  if (
    path === "/operations" &&
    typeof body === "object" &&
    body !== null &&
    "operation" in body &&
    typeof body.operation === "object" &&
    body.operation !== null &&
    "kind" in body.operation &&
    body.operation.kind === "set-instructions"
  )
    headers["X-Outpost-Body"] = "instructions";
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
      forgetSession();
      window.dispatchEvent(new Event("outpost:session-expired"));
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
  submit: async (revision: string, operation: OperationInput, requestId = crypto.randomUUID()) => {
    try {
      return await request<Operation>("/operations", "POST", { requestId, revision, operation });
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

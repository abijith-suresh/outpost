import { For, Show } from "solid-js";
import type {
  OperationInput,
  RecordedWorkspace,
  Snapshot,
  StatusMember,
  Workspace,
  WorkspaceStatus,
} from "./api";
import { SnapshotNotice } from "./feedback";

export function workspaceSummary(workspace: Workspace) {
  if (workspace.state === "invalid") return `Invalid · ${workspace.message}`;
  const members = workspace.members.map((m) => `${m.id} (${m.state})`).join(", ");
  return `${workspace.branch} · ${members} · Created ${workspace.createdAt}`;
}

export function memberSummary(m: StatusMember) {
  const branch =
    m.branch === null
      ? "detached HEAD"
      : m.branch === m.expectedBranch
        ? m.branch
        : `${m.branch} (expected ${m.expectedBranch})`;
  const c = m.changes;
  const changes = c
    ? ` · ${c.staged} staged, ${c.unstaged} unstaged, ${c.untracked} untracked, ${c.conflicted} conflicts`
    : "";
  return `${m.id} (${m.state}): worktree ${m.worktree}${m.worktree === "present" ? `, ${branch}` : ""}${changes}`;
}

export function WorkspacesView(props: {
  snapshot: Snapshot | undefined;
  stale: string;
  writable: boolean;
  busy: boolean;
  activeKind: OperationInput["kind"] | undefined;
  detail: RecordedWorkspace | undefined;
  status: WorkspaceStatus | undefined;
  statusRevision: string;
  onCreate: () => void;
  onOpen: (workspace: RecordedWorkspace) => void;
  onCloseDetail: () => void;
  onCheck: (workspace: RecordedWorkspace) => void;
  onRetry: () => void;
  onLoadMore: () => void;
  onCopy: (value: string | undefined) => void;
}) {
  const detail = () => props.detail;
  return (
    <Show
      when={!props.detail}
      fallback={
        <>
          <button type="button" class="back" onClick={props.onCloseDetail}>
            ← Workspaces
          </button>
          <div class="title">
            <h1>{detail()?.ticket}</h1>
            <button type="button" onClick={() => props.onCopy(detail()?.ticket)}>
              Copy ticket ID
            </button>
          </div>
          <p class="muted">Recorded metadata. Working state is checked only on request.</p>
          <p>
            Checking runs Git in each worktree and changes nothing. Remove workspaces with the CLI
            after their work is merged or saved.
          </p>
          <button
            type="button"
            disabled={props.busy || !props.writable}
            onClick={() => {
              const open = detail();
              if (open) props.onCheck(open);
            }}
          >
            <Show
              when={props.busy && props.activeKind === "inspect-workspace"}
              fallback="Check status"
            >
              <span class="spinner" aria-hidden="true" />
              Checking…
            </Show>
          </button>
          <Show when={props.status}>
            {(r) => (
              <div class="notice" classList={{ ok: r().ready, warn: !r().ready }}>
                <p>
                  Status: {r().ready ? "ready" : "needs attention"} · Checked {r().checkedAt}
                </p>
                <Show when={props.snapshot?.revision !== props.statusRevision}>
                  <p>Recorded state changed since this check. Check again.</p>
                </Show>
                <Show when={r().agents !== "generated"}>
                  <p>Workspace AGENTS.md: {r().agents}</p>
                </Show>
                <For each={r().members}>
                  {(m) => (
                    <>
                      <p>{memberSummary(m)}</p>
                      <Show when={m.blockers.length > 0}>
                        <ul>
                          <For each={m.blockers}>
                            {(b) => (
                              <li>
                                {b.code}: {b.message}
                              </li>
                            )}
                          </For>
                        </ul>
                      </Show>
                    </>
                  )}
                </For>
                <p>This observation describes the time of the check.</p>
              </div>
            )}
          </Show>
          <dl>
            <dt>Created</dt>
            <dd>{detail()?.createdAt}</dd>
            <dt>Branch</dt>
            <dd class="mono">{detail()?.branch}</dd>
            <dt>Recorded path</dt>
            <dd class="mono">
              {detail()?.path}
              <button type="button" onClick={() => props.onCopy(detail()?.path)}>
                Copy path
              </button>
            </dd>
          </dl>
          <h2>Repositories</h2>
          <div class="list">
            <For each={detail()?.members}>
              {(m) => (
                <div class="row">
                  <div>
                    <strong>{m.id}</strong>
                    <p class="meta">
                      <span class="state" classList={{ invalid: m.state !== "active" }}>
                        {m.state}
                      </span>{" "}
                      · Base <span class="mono">{m.base}</span>
                    </p>
                  </div>
                </div>
              )}
            </For>
          </div>
        </>
      }
    >
      <div class="title">
        <h1>Workspaces</h1>
        <button
          type="button"
          class="primary"
          disabled={props.busy || !props.writable}
          onClick={props.onCreate}
        >
          Create workspace
        </button>
      </div>
      <p class="muted">Recorded workspace metadata. Current working state is not checked.</p>
      <SnapshotNotice snapshot={props.snapshot} stale={props.stale} retry={props.onRetry} />
      <div class="list">
        <Show when={props.snapshot} fallback={<p>Loading recorded workspaces…</p>}>
          <For each={props.snapshot?.workspaces} fallback={<p>No workspaces recorded.</p>}>
            {(w) => (
              <div class="row">
                <div>
                  <strong>{w.ticket}</strong>
                  <div class="meta">{workspaceSummary(w)}</div>
                </div>
                <Show when={w.state === "recorded" ? w : undefined}>
                  {(open) => (
                    <button type="button" onClick={() => props.onOpen(open())}>
                      Details
                    </button>
                  )}
                </Show>
              </div>
            )}
          </For>
        </Show>
      </div>
      <Show when={props.snapshot?.nextCursor}>
        <button type="button" onClick={props.onLoadMore}>
          Load more
        </button>
      </Show>
    </Show>
  );
}

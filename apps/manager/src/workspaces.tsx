import { createSignal, For, onCleanup, Show } from "solid-js";
import type { Data, ListedWorkspace, Repository, StatusMember } from "../../cli/src/protocol.js";
import { call, errorMessage } from "./api.js";
import { CreateWorkspaceDialog } from "./dialogs.js";
import { copy, ListNotice, setPageProblem } from "./feedback.js";
import { useManager } from "./inventory.js";

function workspaceSummary(workspace: ListedWorkspace) {
  if (workspace.state === "invalid") return `Invalid · ${workspace.message}`;
  const members = workspace.members.map((m) => `${m.id} (${m.state})`).join(", ");
  return `${workspace.branch} · ${members} · Created ${workspace.createdAt}`;
}

function memberSummary(m: StatusMember) {
  const branch =
    m.branch === null
      ? "detached HEAD"
      : m.branch === m.expectedBranch
        ? m.branch
        : `${m.branch} (expected ${m.expectedBranch})`;
  const c = m.changes;
  const changes = c
    ? ` · ${c.staged} staged, ${c.unstaged} unstaged, ${c.untracked} untracked, ${c.ignored} ignored, ${c.conflicted} conflicts`
    : "";
  return `${m.id} (${m.state}): worktree ${m.worktree}${m.locked ? ", locked" : ""}${m.worktree === "present" ? `, ${branch}` : ""}${changes}`;
}

type Recorded = Extract<ListedWorkspace, { state: "recorded" }>;

function Details(props: { workspace: Recorded; onBack: () => void }) {
  const { pending, workspaces } = useManager();
  const detail = props.workspace;
  const [status, setStatus] = createSignal<Data<"status"> & { checkedAt: string }>();
  const [checking, setChecking] = createSignal(false);
  const controller = new AbortController();
  onCleanup(() => controller.abort());

  async function check() {
    setChecking(true);
    setPageProblem(undefined);
    setStatus(undefined);
    try {
      const result = await call("status", { ticket: detail.ticket }, controller.signal);
      setStatus({ ...result, checkedAt: new Date().toISOString() });
    } catch (error) {
      if (!controller.signal.aborted) setPageProblem({ text: errorMessage(error) });
    } finally {
      setChecking(false);
      if (!controller.signal.aborted) void workspaces.load();
    }
  }

  return (
    <>
      <button type="button" class="back" onClick={props.onBack}>
        ← Workspaces
      </button>
      <div class="title">
        <h1>{detail.ticket}</h1>
        <button type="button" onClick={() => copy(detail.ticket)}>
          Copy ticket ID
        </button>
      </div>
      <p class="muted">Recorded metadata. Working state is checked only on request.</p>
      <p>
        Checking runs Git in each worktree and changes nothing. Remove workspaces with the CLI after
        their work is merged or saved.
      </p>
      <Show when={workspaces.list.error}>
        <ListNotice list={workspaces.list} retry={workspaces.load} />
      </Show>
      <button
        type="button"
        disabled={!!pending() || checking() || !!workspaces.list.error}
        onClick={check}
      >
        <Show when={checking()} fallback="Check status">
          <span class="spinner" aria-hidden="true" />
          Checking…
        </Show>
      </button>
      <Show when={status()}>
        {(r) => (
          <div class="notice" role="status" classList={{ ok: r().ready, warn: !r().ready }}>
            <p>
              Status: {r().ready ? "ready" : "needs attention"} · Checked {r().checkedAt}
            </p>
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
        <dd>{detail.createdAt}</dd>
        <dt>Branch</dt>
        <dd class="mono">{detail.branch}</dd>
        <dt>Recorded path</dt>
        <dd class="mono">
          {detail.path}
          <button type="button" onClick={() => copy(detail.path)}>
            Copy path
          </button>
        </dd>
      </dl>
      <h2>Repositories</h2>
      <div class="list">
        <For each={detail.members}>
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
  );
}

export function WorkspacesView() {
  const { workspaces, pending } = useManager();
  const [selected, setSelected] = createSignal("");
  const [creating, setCreating] = createSignal<{ repos: readonly Repository[]; root: string }>();
  const [loading, setLoading] = createSignal(false);
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const detail = () =>
    workspaces.list.items?.find(
      (item): item is Recorded => item.ticket === selected() && item.state === "recorded"
    );

  async function openCreate() {
    setLoading(true);
    setPageProblem(undefined);
    try {
      const [{ repositories }, config] = await Promise.all([
        call("repo list", { tags: [] }, controller.signal),
        call("config show", {}, controller.signal),
      ]);
      setCreating({ repos: repositories, root: config.worktreesRoot });
    } catch (error) {
      if (!controller.signal.aborted) setPageProblem({ text: errorMessage(error) });
    } finally {
      setLoading(false);
    }
  }

  return (
    <Show
      when={detail()}
      keyed
      fallback={
        <>
          <div class="title">
            <h1>Workspaces</h1>
            <button
              type="button"
              class="primary"
              disabled={
                !!pending() || loading() || !workspaces.list.items || !!workspaces.list.error
              }
              onClick={openCreate}
            >
              <Show when={loading()}>
                <span class="spinner" aria-hidden="true" />
              </Show>{" "}
              Create workspace
            </button>
          </div>
          <p class="muted">Recorded workspace metadata. Current working state is not checked.</p>
          <ListNotice list={workspaces.list} retry={workspaces.load} />
          <div class="list">
            <Show
              when={workspaces.list.items}
              fallback={!workspaces.list.error && <p>Loading recorded workspaces…</p>}
            >
              <For each={workspaces.list.items} fallback={<p>No workspaces recorded.</p>}>
                {(w) => (
                  <div class="row">
                    <div>
                      <strong>{w.ticket}</strong>
                      <div class="meta">{workspaceSummary(w)}</div>
                    </div>
                    <Show when={w.state === "recorded"}>
                      <button type="button" onClick={() => setSelected(w.ticket)}>
                        Details
                      </button>
                    </Show>
                  </div>
                )}
              </For>
            </Show>
          </div>

          <Show when={creating()}>
            {(data) => (
              <CreateWorkspaceDialog
                repos={data().repos}
                root={data().root}
                onClose={() => setCreating(undefined)}
              />
            )}
          </Show>
        </>
      }
    >
      {(workspace) => <Details workspace={workspace} onBack={() => setSelected("")} />}
    </Show>
  );
}

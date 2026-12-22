import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { createStore } from "solid-js/store";
import type { Data, ListedWorkspace, MemberState, Repository } from "../../cli/src/protocol.js";
import { call, errorMessage } from "./api.js";
import { CreateWorkspaceDialog } from "./dialogs.js";
import { ListNotice, setPageProblem } from "./feedback.js";
import { Icon } from "./icons.js";
import { useManager } from "./inventory.js";
import { RemoveWorkspaceDialog } from "./remove-dialog.js";
import { Badge } from "./ui/badge.js";
import { Button } from "./ui/button.js";
import { CopyButton } from "./ui/copy-button.js";
import { EmptyState, PageHeader } from "./ui/page.js";
import { Path } from "./ui/path.js";
import {
  type Attention,
  attention,
  blockerText,
  memberFacts,
  Prose,
  STATE_LABEL,
  shownBlockers,
} from "./workspace-facts.js";

type Recorded = Extract<ListedWorkspace, { state: "recorded" }>;

function age(date: Date, now: number) {
  const minutes = Math.floor((now - date.getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  if (minutes < 10080) return `${Math.floor(minutes / 1440)}d ago`;
  return date.toLocaleDateString();
}

function Age(props: { time: string; now: number }) {
  const date = createMemo(() => new Date(props.time));
  return (
    <time datetime={props.time} title={date().toLocaleString()}>
      {age(date(), props.now)}
    </time>
  );
}

function State(props: { state: MemberState }) {
  return (
    <Show when={STATE_LABEL[props.state]}>
      {(label) => (
        <>
          {" "}
          <Badge tone="warn">{label()}</Badge>
        </>
      )}
    </Show>
  );
}

/** Runs `run` when the window regains focus or the tab becomes visible again. */
function onReturn(run: () => void) {
  const visible = () => {
    if (!document.hidden) run();
  };
  window.addEventListener("focus", run);
  document.addEventListener("visibilitychange", visible);
  onCleanup(() => {
    window.removeEventListener("focus", run);
    document.removeEventListener("visibilitychange", visible);
  });
}

/** Workspace badges, keyed by ticket and creation time, so a recreated ticket starts fresh. */
type Badges = Record<string, Attention | null>;
const key = (workspace: { ticket: string; createdAt: string }) =>
  `${workspace.ticket}\n${workspace.createdAt}`;

function Details(props: {
  workspace: Recorded;
  now: number;
  onBack: () => void;
  onStatus: (status: Data<"status">) => void;
}) {
  const { pending, workspaces } = useManager();
  const detail = props.workspace;
  const [status, setStatus] = createSignal<Data<"status">>();
  const [problem, setProblem] = createSignal("");
  const [removing, setRemoving] = createSignal(false);
  const controller = new AbortController();
  let checking = false;
  /** A check asked for while one runs, such as on focus, runs once it finishes. */
  let again = false;
  onCleanup(() => controller.abort());

  async function check() {
    if (untrack(pending)) return;
    if (checking) {
      again = true;
      return;
    }
    checking = true;
    again = false;
    try {
      const result = await call("status", { ticket: detail.ticket }, controller.signal);
      setStatus(result);
      setProblem("");
      props.onStatus(result);
    } catch (error) {
      if (!controller.signal.aborted) setProblem(errorMessage(error));
    } finally {
      checking = false;
      if (again && !controller.signal.aborted) void check();
    }
  }

  onMount(() => {
    document.querySelector("main")?.focus();
    window.scrollTo(0, 0);
    void check();
  });
  onReturn(() => void check());
  // After a create or a removal anywhere in the manager, look again.
  createEffect(
    on(
      () => !!pending(),
      (now, before) => {
        if (before && !now) void check();
      },
      { defer: true }
    )
  );

  const live = createMemo(() => {
    const result = status();
    return result?.createdAt === detail.createdAt ? result : undefined;
  });
  const members = createMemo(() => new Map(live()?.members.map((m) => [m.id, m])));
  const badge = createMemo(() => {
    const result = live();
    const found = result && attention(result);
    return found?.tone === "danger" ? found : undefined;
  });

  return (
    <>
      <Button variant="ghost" size="sm" class="back" onClick={props.onBack}>
        ← Workspaces
      </Button>
      <div class="workspace-heading">
        <h1>{detail.ticket}</h1>
        <span class="workspace-value">
          <code>{detail.branch}</code>
          <CopyButton label="Copy branch" value={detail.branch} />
        </span>
        <Show when={badge()}>{(found) => <Badge tone="danger">{found().label}</Badge>}</Show>
        <Button
          variant="danger-outline"
          class="workspace-remove"
          disabled={!!pending()}
          onClick={() => setRemoving(true)}
        >
          Remove
        </Button>
      </div>
      <div class="workspace-info">
        <span class="workspace-value">
          <Path path={detail.path} />
          <CopyButton label="Copy workspace path" value={detail.path} />
        </span>
        <span>
          Created <Age time={detail.createdAt} now={props.now} />
        </span>
      </div>
      <Show when={workspaces.list.error}>
        <ListNotice what="workspaces" list={workspaces.list} />
      </Show>
      <Show when={problem()}>
        <p class="notice" role="alert">
          {problem()}
        </p>
      </Show>
      <Show when={live()?.agents === "modified"}>
        <p class="workspace-note">AGENTS.md was edited after Outpost created it.</p>
      </Show>
      <ul class="list workspace-members" aria-label="Repositories">
        <For each={detail.members}>
          {(m) => {
            const member = () => members().get(m.id);
            const facts = () => {
              const current = member();
              return current ? memberFacts(current) : [];
            };
            const blockers = () => {
              const current = member();
              return current ? shownBlockers(current) : [];
            };
            return (
              <li>
                <strong>
                  {m.id}
                  <State state={m.state} />
                </strong>
                <span class="workspace-facts">
                  <For each={facts()}>
                    {(fact) => <span data-tone={fact.tone}>{fact.text}</span>}
                  </For>
                </span>
                <span class="workspace-base" title={member()?.base.commit}>
                  from <span class="mono">{m.base}</span>
                </span>
                <For each={blockers()}>
                  {(b) => (
                    <p class="workspace-blocker">
                      <Prose
                        text={blockerText(b.code, {
                          branch: detail.branch,
                          actual: member()?.branch,
                          message: b.message,
                        })}
                      />
                    </p>
                  )}
                </For>
              </li>
            );
          }}
        </For>
      </ul>
      <Show when={removing()}>
        <RemoveWorkspaceDialog
          ticket={detail.ticket}
          branch={detail.branch}
          onClose={() => setRemoving(false)}
          onRemoved={() => {
            setRemoving(false);
            props.onBack();
          }}
        />
      </Show>
    </>
  );
}

export function WorkspacesView() {
  const { workspaces, pending } = useManager();
  const [selected, setSelected] = createSignal("");
  const [creating, setCreating] = createSignal<{ repos: readonly Repository[]; root: string }>();
  const [loading, setLoading] = createSignal(false);
  const [badges, setBadges] = createStore<Badges>({});
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const [now, setNow] = createSignal(Date.now());
  const timer = window.setInterval(() => setNow(Date.now()), 30000);
  onCleanup(() => clearInterval(timer));
  const recorded = createMemo(() =>
    (workspaces.list.items ?? []).filter((item): item is Recorded => item.state === "recorded")
  );
  const detail = () => recorded().find((item) => item.ticket === selected());
  // A workspace removed elsewhere closes its details, so background checks start again.
  createEffect(() => {
    if (selected() && workspaces.list.items && !detail()) setSelected("");
  });

  function remember(status: Data<"status">) {
    setBadges(key(status), attention(status) ?? null);
  }

  /**
   * Checks each listed workspace in the background, two at a time, so a row can say when it has
   * local changes or needs attention. Clean workspaces show nothing.
   */
  let scan: AbortController | undefined;
  function check(only?: (workspace: Recorded) => boolean) {
    if (untrack(pending) || untrack(selected)) return;
    const queue = untrack(recorded).filter((workspace) => !only || only(workspace));
    if (!queue.length) return;
    scan?.abort();
    const current = new AbortController();
    scan = current;
    const worker = async () => {
      for (let next = queue.shift(); next && !current.signal.aborted; next = queue.shift()) {
        try {
          remember(await call("status", { ticket: next.ticket }, current.signal));
        } catch {
          // No badge then. The details page says what went wrong.
          if (!current.signal.aborted) setBadges(key(next), null);
        }
      }
    };
    void Promise.all([worker(), worker()]);
  }
  onCleanup(() => scan?.abort());
  onReturn(() => check());
  // Workspaces not checked yet, such as a new one, then all of them whenever the list shows again.
  createEffect(on(recorded, () => check((workspace) => !(key(workspace) in badges))));
  createEffect(
    on(selected, (ticket, before) => {
      if (before && !ticket) check();
    })
  );

  async function openCreate() {
    if (loading()) return;
    setLoading(true);
    setPageProblem(undefined);
    try {
      const [{ repositories }, config] = await Promise.all([
        call("repo list", { tags: [] }, controller.signal),
        call("config list", {}, controller.signal),
      ]);
      setCreating({ repos: repositories, root: config.worktreesRoot });
    } catch (error) {
      if (!controller.signal.aborted) setPageProblem({ text: errorMessage(error) });
    } finally {
      setLoading(false);
    }
  }

  function back() {
    const ticket = selected();
    setSelected("");
    queueMicrotask(() => {
      const row = document.querySelector<HTMLButtonElement>(
        `[data-ticket="${CSS.escape(ticket)}"]`
      );
      if (row) row.focus();
      else document.querySelector("main")?.focus();
    });
  }

  function CreateButton() {
    return (
      <Button
        variant="primary"
        busy={loading()}
        disabled={!!pending() || !workspaces.list.items || !!workspaces.list.error}
        onClick={openCreate}
      >
        Create workspace
      </Button>
    );
  }

  return (
    <Show
      when={detail()}
      keyed
      fallback={
        <>
          <PageHeader title="Workspaces">
            <Show when={workspaces.list.items?.length}>
              <CreateButton />
            </Show>
          </PageHeader>
          <Show when={workspaces.list.error}>
            <ListNotice what="workspaces" list={workspaces.list} />
          </Show>
          <Show
            when={workspaces.list.items}
            fallback={!workspaces.list.error && <p class="muted">Loading workspaces…</p>}
          >
            <Show
              when={workspaces.list.items?.length}
              fallback={
                <EmptyState text="No workspaces yet.">
                  <CreateButton />
                </EmptyState>
              }
            >
              <ul class="list workspace-list">
                <For each={workspaces.list.items}>
                  {(w) => (
                    <li>
                      <Show
                        when={w.state === "recorded" && w}
                        fallback={
                          w.state === "invalid" && (
                            <div class="workspace-invalid">
                              <strong>{w.ticket}</strong> <Badge tone="danger">Can't read</Badge>
                              <div class="meta">{w.message}</div>
                              <span class="workspace-value">
                                <code>outpost doctor</code>
                                <CopyButton label="Copy outpost doctor" value="outpost doctor" />
                              </span>
                            </div>
                          )
                        }
                      >
                        {(workspace) => (
                          <button
                            type="button"
                            class="workspace-row"
                            data-ticket={w.ticket}
                            onClick={() => setSelected(w.ticket)}
                          >
                            <span class="workspace-ticket">
                              {w.ticket}
                              <Show when={badges[key(workspace())]}>
                                {(found) => <Badge tone={found().tone}>{found().label}</Badge>}
                              </Show>
                            </span>
                            <Age time={workspace().createdAt} now={now()} />
                            <Icon name="chevron" size={14} />
                            <span class="meta">
                              <span class="mono">{workspace().branch}</span> ·{" "}
                              <For each={workspace().members}>
                                {(m, i) => (
                                  <>
                                    {i() ? ", " : ""}
                                    {m.id}
                                    <State state={m.state} />
                                  </>
                                )}
                              </For>
                            </span>
                          </button>
                        )}
                      </Show>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </Show>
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
      {(workspace) => (
        <Details workspace={workspace} now={now()} onBack={back} onStatus={remember} />
      )}
    </Show>
  );
}

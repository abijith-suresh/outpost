import { createEffect, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { render } from "solid-js/web";
import {
  ApiError,
  api,
  consumeProof,
  forgetSession,
  type Operation,
  type OperationInput,
  pair,
  type RecordedWorkspace,
  type Repository,
  type Settings,
  type Snapshot,
  type StatusMember,
  UnknownOperationFailure,
  type Workspace,
  type WorkspaceStatus,
} from "./api";
import "./style.css";

function App() {
  const [session, setSession] = createSignal(false),
    [section, setSection] = createSignal<"repositories" | "workspaces" | "settings">(
      "repositories"
    );
  const [snapshot, setSnapshot] = createSignal<Snapshot>(),
    [stale, setStale] = createSignal(""),
    [error, setError] = createSignal("");
  const [detail, setDetail] = createSignal<RecordedWorkspace>(),
    [settings, setSettings] = createSignal<Settings>(),
    [dialog, setDialog] = createSignal("");
  const [status, setStatus] = createSignal<WorkspaceStatus>(),
    [statusRevision, setStatusRevision] = createSignal("");
  const [createRepos, setCreateRepos] = createSignal<Repository[]>([]),
    [createSelected, setCreateSelected] = createSignal<string[]>([]),
    [createTicket, setCreateTicket] = createSignal(""),
    [createType, setCreateType] = createSignal("feat"),
    [createTags, setCreateTags] = createSignal(""),
    [createBase, setCreateBase] = createSignal(""),
    [createBranch, setCreateBranch] = createSignal(""),
    [createOffline, setCreateOffline] = createSignal(false),
    [createRoot, setCreateRoot] = createSignal("");
  const [selected, setSelected] = createSignal(""),
    [source, setSource] = createSignal(""),
    [repoId, setRepoId] = createSignal(""),
    [remoteName, setRemoteName] = createSignal(""),
    [baseBranch, setBaseBranch] = createSignal(""),
    [path, setPath] = createSignal(""),
    [tags, setTags] = createSignal(""),
    [instructions, setInstructions] = createSignal("");
  const [operation, setOperation] = createSignal<Operation>(),
    [busy, setBusy] = createSignal(false),
    [menu, setMenu] = createSignal(false);
  const [search, setSearch] = createSignal("");
  const [tagFilter, setTagFilter] = createSignal("");
  const [groupTags, setGroupTags] = createSignal(false);
  const [repoDetail, setRepoDetail] = createSignal("");
  const [repoActions, setRepoActions] = createSignal("");
  const writable = () => !!snapshot() && snapshot()?.state !== "invalid";
  const list = (value: string) =>
    value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  const visibleRepositories = () => {
    const terms = list(tagFilter());
    const repos = (snapshot()?.repositories ?? []).filter(
      (repo) =>
        repo.id.toLocaleLowerCase().includes(search().toLocaleLowerCase()) &&
        terms.every((tag) => repo.tags.includes(tag))
    );
    if (!groupTags()) return repos.map((repo) => ({ repo, heading: "" }));
    const groups = new Map<string, typeof repos>();
    for (const repo of repos)
      for (const key of repo.tags.length ? repo.tags.map((tag) => `tag:${tag}`) : ["untagged"])
        groups.set(key, [...(groups.get(key) ?? []), repo]);
    return [...groups]
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([key, rows]) =>
        rows.map((repo, index) => ({
          repo,
          heading: index === 0 ? (key === "untagged" ? "Untagged" : key.slice(4)) : "",
        }))
      );
  };
  const [fieldErrors, setFieldErrors] = createSignal<{ source?: string }>({});
  const [dialogError, setDialogError] = createSignal("");
  let loadedPages = 1;
  const [dialogRevision, setDialogRevision] = createSignal<string>();
  async function copyPath(value: string | undefined) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      setError("Clipboard unavailable. Select the recorded value and copy it manually.");
    }
  }
  let controller: AbortController | undefined;
  let pollTimer: number | undefined;
  let activeInput: OperationInput | undefined;
  let activeRevision = "";
  const message = (e: unknown) => (e instanceof Error ? e.message : "Request failed.");
  async function load(cursor?: string) {
    if (section() === "settings" || !session()) return;
    controller?.abort();
    const c = new AbortController();
    controller = c;
    try {
      let data = await api.snapshot(section() as "repositories" | "workspaces", cursor, c.signal);
      if (!cursor)
        for (let page = 1; page < loadedPages && data.nextCursor; page++) {
          const next = await api.snapshot(
            section() as "repositories" | "workspaces",
            data.nextCursor,
            c.signal
          );
          data = {
            ...next,
            repositories: [...data.repositories, ...next.repositories],
            workspaces: [...data.workspaces, ...next.workspaces],
          };
        }
      else loadedPages++;
      if (c.signal.aborted) return;
      setSnapshot((old) =>
        !cursor &&
        old &&
        old.revision === data.revision &&
        old.state === data.state &&
        old.notice === data.notice &&
        old.repositories.length === data.repositories.length &&
        old.workspaces.length === data.workspaces.length
          ? old
          : cursor && old
            ? {
                ...data,
                repositories: [...old.repositories, ...data.repositories],
                workspaces: [...old.workspaces, ...data.workspaces],
              }
            : data
      );
      const open = detail();
      const current = open && data.workspaces.find((w) => w.handle === open.handle);
      if (current?.state === "recorded") setDetail(current);
      setStale("");
    } catch (e) {
      if (!c.signal.aborted) setStale(message(e));
    }
  }
  createEffect(() => {
    const view = section();
    const paired = session();
    controller?.abort();
    setSnapshot(undefined);
    loadedPages = 1;
    setDetail(undefined);
    let stopped = false;
    let scheduled: number | undefined;
    onCleanup(() => {
      stopped = true;
      if (scheduled !== undefined) clearTimeout(scheduled);
      controller?.abort();
    });
    if (!paired || view === "settings") return;
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible" && !untrack(dialog)) await load();
      if (!stopped) scheduled = window.setTimeout(tick, 5000);
    };
    void tick();
  });
  const visibility = () => {
    if (document.visibilityState === "hidden") controller?.abort();
    else void load();
  };
  document.addEventListener("visibilitychange", visibility);
  onCleanup(() => {
    controller?.abort();
    if (pollTimer) clearTimeout(pollTimer);
    document.removeEventListener("visibilitychange", visibility);
  });
  const repair = () => {
    const proof = consumeProof();
    if (proof)
      void pair(proof)
        .then(() => setSession(true))
        .catch((e) => setError(message(e)));
  };
  const expired = () => {
    setSession(false);
    setSettings(undefined);
    setError("Session expired. Request a new pairing link in the terminal.");
  };
  window.addEventListener("hashchange", repair);
  window.addEventListener("outpost:session-expired", expired);
  onCleanup(() => {
    window.removeEventListener("hashchange", repair);
    window.removeEventListener("outpost:session-expired", expired);
  });
  repair();
  async function follow(op: Operation) {
    setOperation(op);
    if (
      activeInput?.kind === "inspect-workspace" &&
      activeInput.handle === detail()?.handle &&
      op.result?.kind === "workspace-status"
    ) {
      setStatus(op.result);
      setStatusRevision(activeRevision);
    }
    if (["accepted", "running", "draining"].includes(op.state)) {
      pollTimer = window.setTimeout(async () => {
        try {
          await follow(await api.operation(op.id));
        } catch {
          setOperation({
            ...op,
            state: "unknown",
            message: "The outcome is unknown. Do not resubmit automatically.",
          });
          setBusy(false);
        }
      }, 1000);
    } else {
      setBusy(false);
      if (section() === "settings") {
        try {
          const latest = await api.settings();
          setSettings(latest);
          if (op.state === "succeeded") {
            if (activeInput?.kind === "set-future-root") setPath(latest.worktreesRoot);
            if (
              activeInput?.kind === "set-instructions" ||
              activeInput?.kind === "clear-instructions"
            )
              setInstructions(latest.extraInstructions);
          }
        } catch (e) {
          setError(message(e));
        }
      } else void load();
    }
  }
  async function submit(
    input: OperationInput,
    revision = dialogRevision() ?? snapshot()?.revision
  ) {
    if (!revision || busy()) return;
    const submittedDialog = dialog();
    if (input.kind === "add-repository") {
      const control = [...input.source].some(
        (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
      );
      const errors: { source?: string } = {};
      if (!input.source.trim() || control)
        errors.source = "Enter a remote URL or an absolute clone path.";
      setFieldErrors(errors);
      if (errors.source) {
        queueMicrotask(() => document.getElementById("source")?.focus());
        return;
      }
    }
    if (input.kind === "create-workspace") {
      const matches = createRepos().filter(
        (r) =>
          (input.selection.handles.length === 0 || input.selection.handles.includes(r.handle)) &&
          input.selection.tags.every((t) => r.tags.includes(t))
      );
      let problem = "";
      if (!input.ticket.trim()) problem = "Enter a ticket.";
      else if (!input.type && !input.branch) problem = "Enter a branch type or an exact branch.";
      else if (!input.selection.handles.length && !input.selection.tags.length)
        problem = "Select repositories or enter tags.";
      else if (!matches.length) problem = "No repositories match the selection and tags.";
      if (problem) {
        setDialogError(problem);
        return;
      }
    }
    setDialogError("");
    const requestId = crypto.randomUUID();
    setOperation({
      id: requestId,
      state: "submitting",
      message: "Waiting for the manager to admit this request.",
    });
    setBusy(true);
    activeInput = input;
    activeRevision = revision;
    setError("");
    try {
      const accepted = await api.submit(revision, input, requestId);
      if (accepted.state === "failed") {
        if (operation()?.id === requestId) setOperation(accepted);
        setBusy(false);
        if (dialog() === submittedDialog)
          setDialogError(
            accepted.message ?? "Action refused. Check the entered fields and selected state."
          );
        else setError(accepted.message ?? "Action refused.");
        return;
      }
      if (dialog() === submittedDialog) closeDialog();
      await follow(accepted);
    } catch (e) {
      setBusy(false);
      if (e instanceof ApiError) {
        if (operation()?.id === requestId)
          setOperation({ id: requestId, state: "failed", message: message(e) });
        if (dialog() === submittedDialog) setDialogError(message(e));
        else setError(message(e));
        return;
      }
      if (e instanceof UnknownOperationFailure) {
        setOperation({ id: e.requestId, state: "unknown", message: e.message });
        if (dialog() === submittedDialog) closeDialog();
      }
      setError(
        `Request outcome may be unknown. ${message(e)} Reload before deliberately submitting again.`
      );
    }
  }
  function openWorkspace(workspace: RecordedWorkspace) {
    setStatus(undefined);
    setDetail(workspace);
  }
  async function openCreate() {
    try {
      let page = await api.snapshot("repositories");
      const revision = page.revision;
      const repos = [...page.repositories];
      while (page.nextCursor) {
        page = await api.snapshot("repositories", page.nextCursor);
        if (page.revision !== revision || repos.length + page.repositories.length > 128)
          throw new Error("Repository list changed or exceeds the selection limit. Use the CLI.");
        repos.push(...page.repositories);
      }
      const settings = await api.settings();
      if (settings.revision !== revision || page.state === "invalid")
        throw new Error("Recorded state changed. Reload and try again.");
      setCreateRepos(repos);
      setCreateSelected([]);
      setCreateTicket("");
      setCreateType("feat");
      setCreateTags("");
      setCreateBase("");
      setCreateBranch("");
      setCreateOffline(false);
      setCreateRoot(settings.worktreesRoot);
      openDialog("create");
      setDialogRevision(revision);
    } catch (e) {
      setError(message(e));
    }
  }
  async function editSettings() {
    try {
      const s = await api.settings();
      setSettings(s);
      setPath(s.worktreesRoot);
      setInstructions(s.extraInstructions);
    } catch (e) {
      setError(message(e));
    }
  }
  let dialogTrigger: HTMLElement | undefined;
  function openDialog(kind: string, handle = "") {
    setDialogRevision(snapshot()?.revision ?? settings()?.revision);
    dialogTrigger =
      document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    const mobileTrigger = dialogTrigger
      ?.closest(".repository-actions")
      ?.querySelector<HTMLButtonElement>(".mobile-actions-toggle");
    if (mobileTrigger?.getClientRects().length) dialogTrigger = mobileTrigger;
    setRepoActions("");
    setSelected(handle);
    setDialogError("");
    setFieldErrors({});
    setDialog(kind);
    setError("");
  }
  function closeDialog() {
    queueMicrotask(() => dialogTrigger?.isConnected && dialogTrigger.focus());
    setDialog("");
  }
  createEffect(() => {
    if (dialog())
      queueMicrotask(() => document.querySelector<HTMLDialogElement>("dialog")?.showModal());
  });
  return (
    <>
      <Show
        when={session()}
        fallback={
          <main class="pair">
            <h1>Outpost</h1>
            <h2>Connect to the manager</h2>
            <p>
              Use the pairing link shown in the terminal. Press p in the manager terminal for a new
              link.
            </p>
            <Show when={error()}>
              <p role="alert">{error()}</p>
            </Show>
          </main>
        }
      >
        <div class="shell">
          <aside>
            <Brand />
            <nav aria-label="Main navigation">
              <For each={["repositories", "workspaces", "settings"] as const}>
                {(item) => (
                  <button
                    type="button"
                    classList={{ active: section() === item }}
                    onClick={() => {
                      setSection(item);
                      setMenu(false);
                      setSettings(undefined);
                    }}
                  >
                    {item[0].toUpperCase() + item.slice(1)}
                  </button>
                )}
              </For>
            </nav>
            <div class="aside-actions">
              <button type="button" onClick={() => openDialog("signout")}>
                Sign out
              </button>
              <button type="button" onClick={() => openDialog("stop")}>
                Stop manager
              </button>
            </div>
          </aside>
          <header class="mobile">
            <Brand />
            <button type="button" onClick={() => setMenu(!menu())} aria-expanded={menu()}>
              Menu
            </button>
            <Show when={menu()}>
              <nav>
                <For each={["repositories", "workspaces", "settings"] as const}>
                  {(item) => (
                    <button
                      type="button"
                      onClick={() => {
                        setSection(item);
                        setMenu(false);
                        setSettings(undefined);
                      }}
                    >
                      {item[0].toUpperCase() + item.slice(1)}
                    </button>
                  )}
                </For>
                <button type="button" onClick={() => openDialog("signout")}>
                  Sign out
                </button>
                <button type="button" onClick={() => openDialog("stop")}>
                  Stop manager
                </button>
              </nav>
            </Show>
          </header>
          <main>
            <Show when={error()}>
              <div class="notice" role="alert">
                {error()}{" "}
                <button type="button" onClick={() => setError("")}>
                  Dismiss
                </button>
              </div>
            </Show>
            <Show when={operation()}>
              {(op) => (
                <div class="notice" role="status">
                  Operation: {op().state}. {op().message} {(() => {
                    const result = op().result;
                    return result?.kind === "workspace-created"
                      ? ` ${result.ticket}: ${result.memberCount} repositories.`
                      : "";
                  })()}
                  <Show when={op().state === "unknown" && op().id}>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await follow(await api.operation(op().id));
                        } catch (e) {
                          setError(message(e));
                        }
                      }}
                    >
                      Check outcome
                    </button>
                  </Show>
                  <Show when={busy() && op().id && !dialog()}>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await follow(await api.cancel(op().id));
                        } catch (e) {
                          setError(message(e));
                        }
                      }}
                    >
                      Cancel operation
                    </button>
                  </Show>
                </div>
              )}
            </Show>
            <Show when={section() === "repositories"}>
              <div class="title">
                <h1>Repositories</h1>
                <div class="actions">
                  <button
                    type="button"
                    class="primary"
                    disabled={busy() || !writable()}
                    onClick={() => {
                      setSource("");
                      setRepoId("");
                      setRemoteName("");
                      setBaseBranch("");
                      setTags("");
                      openDialog("add");
                    }}
                  >
                    Add repository
                  </button>
                </div>
              </div>
              <p class="muted">
                Registered remotes. Each store is created by the first workspace that uses it.
              </p>
              <SnapshotNotice snapshot={snapshot()} stale={stale()} />
              <div class="filters">
                <label>
                  Search loaded repositories
                  <input value={search()} onInput={(e) => setSearch(e.currentTarget.value)} />
                </label>
                <label>
                  Filter by tags
                  <input
                    value={tagFilter()}
                    onInput={(e) => setTagFilter(e.currentTarget.value)}
                    placeholder="tag, another tag"
                  />
                </label>
                <button
                  type="button"
                  aria-pressed={groupTags()}
                  onClick={() => setGroupTags(!groupTags())}
                >
                  Group by tag
                </button>
              </div>
              <div class="list">
                <Show when={snapshot()} fallback={<p>Loading recorded repositories...</p>}>
                  <For
                    each={visibleRepositories()}
                    fallback={
                      <p>
                        {search().trim() || tagFilter().trim()
                          ? "No repositories match these filters."
                          : "No repositories registered."}
                      </p>
                    }
                  >
                    {(entry) => {
                      const r = entry.repo;
                      return (
                        <>
                          <Show when={entry.heading}>
                            <h2 class="group-heading">{entry.heading}</h2>
                          </Show>
                          <div class="row">
                            <div>
                              <button
                                type="button"
                                class="text"
                                aria-expanded={repoDetail() === r.handle}
                                onClick={() =>
                                  setRepoDetail(repoDetail() === r.handle ? "" : r.handle)
                                }
                              >
                                {r.id}
                              </button>
                              <div class="meta mono">{r.remoteUrl}</div>
                              <div class="meta">
                                Default base: {r.baseBranch ?? "remote HEAD"} ·{" "}
                                {r.storeInitialized ? "Store initialized" : "Store not created yet"}
                                {repoDetail() === r.handle && (
                                  <>
                                    {" "}
                                    · Added {r.addedAt}
                                    <button
                                      type="button"
                                      onClick={() => void copyPath(r.remoteUrl)}
                                    >
                                      Copy URL
                                    </button>
                                  </>
                                )}
                              </div>
                              <Show when={r.tags.length > 0}>
                                <div class="meta">Tags: {r.tags.join(", ")}</div>
                              </Show>
                            </div>
                            <fieldset
                              class="repository-actions"
                              aria-label={`Actions for ${r.id}`}
                              onKeyDown={(event) => {
                                if (event.key === "Escape") {
                                  setRepoActions("");
                                  event.currentTarget
                                    .querySelector<HTMLButtonElement>(".mobile-actions-toggle")
                                    ?.focus();
                                }
                              }}
                            >
                              <button
                                type="button"
                                class="mobile-actions-toggle"
                                aria-label={`Actions for ${r.id}`}
                                aria-expanded={repoActions() === r.handle}
                                onClick={() =>
                                  setRepoActions(repoActions() === r.handle ? "" : r.handle)
                                }
                              >
                                Actions
                              </button>
                              <div
                                class="actions"
                                classList={{ "mobile-open": repoActions() === r.handle }}
                              >
                                <button
                                  type="button"
                                  disabled={busy() || !writable()}
                                  onClick={() => {
                                    setBaseBranch(r.baseBranch ?? "");
                                    setTags(r.tags.join(", "));
                                    openDialog("edit", r.handle);
                                  }}
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  disabled={busy() || !writable()}
                                  onClick={() => openDialog("unregister", r.handle)}
                                >
                                  Unregister
                                </button>
                              </div>
                            </fieldset>
                          </div>
                        </>
                      );
                    }}
                  </For>
                </Show>
              </div>
              <Show when={snapshot()?.nextCursor}>
                <p class="muted">Filters apply to loaded repositories.</p>
                <button
                  type="button"
                  onClick={() => void load(snapshot()?.nextCursor || undefined)}
                >
                  Load more
                </button>
              </Show>
            </Show>
            <Show when={section() === "workspaces"}>
              <Show
                when={!detail()}
                fallback={
                  <>
                    <button type="button" class="back" onClick={() => setDetail(undefined)}>
                      ← Workspaces
                    </button>
                    <div class="title">
                      <h1>{detail()?.ticket}</h1>
                      <button type="button" onClick={() => void copyPath(detail()?.ticket)}>
                        Copy ticket ID
                      </button>
                    </div>
                    <p class="muted">
                      Recorded metadata. Working state is checked only on request.
                    </p>
                    <p>
                      Checking runs Git in each worktree and changes nothing. Remove workspaces with
                      the CLI after their work is merged or saved.
                    </p>
                    <button
                      type="button"
                      disabled={busy() || !writable()}
                      onClick={() => {
                        const open = detail();
                        if (!open) return;
                        setStatus(undefined);
                        void submit(
                          { kind: "inspect-workspace", handle: open.handle },
                          snapshot()?.revision
                        );
                      }}
                    >
                      Check status
                    </button>
                    <Show when={status()}>
                      {(r) => (
                        <div class="notice">
                          <p>
                            Status: {r().ready ? "ready" : "needs attention"} · Checked{" "}
                            {r().checkedAt}
                          </p>
                          <Show when={snapshot()?.revision !== statusRevision()}>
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
                        <button type="button" onClick={() => void copyPath(detail()?.path)}>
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
                    disabled={busy() || !writable()}
                    onClick={() => void openCreate()}
                  >
                    Create workspace
                  </button>
                </div>
                <p class="muted">
                  Recorded workspace metadata. Current working state is not checked.
                </p>
                <SnapshotNotice snapshot={snapshot()} stale={stale()} />
                <div class="list">
                  <Show when={snapshot()} fallback={<p>Loading recorded workspaces...</p>}>
                    <For each={snapshot()?.workspaces} fallback={<p>No workspaces recorded.</p>}>
                      {(w) => (
                        <div class="row">
                          <div>
                            <strong>{w.ticket}</strong>
                            <div class="meta">{workspaceSummary(w)}</div>
                          </div>
                          <Show when={recorded(w)}>
                            {(open) => (
                              <button type="button" onClick={() => openWorkspace(open())}>
                                Details
                              </button>
                            )}
                          </Show>
                        </div>
                      )}
                    </For>
                  </Show>
                </div>
                <Show when={snapshot()?.nextCursor}>
                  <button
                    type="button"
                    onClick={() => void load(snapshot()?.nextCursor || undefined)}
                  >
                    Load more
                  </button>
                </Show>
              </Show>
            </Show>
            <Show when={section() === "settings"}>
              <h1>Settings</h1>
              <p class="muted">Changes apply to future workspaces.</p>
              <Show
                when={settings()}
                fallback={
                  <button type="button" onClick={() => void editSettings()}>
                    Open settings editor
                  </button>
                }
              >
                {(s) => (
                  <>
                    <section>
                      <h2>Worktree root</h2>
                      <p class="muted">
                        New workspaces only. Existing workspace paths stay unchanged.
                      </p>
                      <label for="worktree-root">Absolute path</label>
                      <input
                        id="worktree-root"
                        value={path()}
                        onInput={(e) => setPath(e.currentTarget.value)}
                      />
                      <button
                        type="button"
                        disabled={busy()}
                        onClick={() =>
                          void submit(
                            { kind: "set-future-root", absolutePath: path() },
                            s().revision
                          )
                        }
                      >
                        Save root
                      </button>
                    </section>
                    <section>
                      <h2>Extra guidance</h2>
                      <label for="instructions">Plaintext guidance</label>
                      <textarea
                        id="instructions"
                        value={instructions()}
                        onInput={(e) => setInstructions(e.currentTarget.value)}
                      />
                      <h3>Pending plaintext</h3>
                      <pre>{instructions()}</pre>
                      <div class="actions">
                        <button
                          type="button"
                          disabled={busy()}
                          onClick={() =>
                            void submit(
                              { kind: "set-instructions", text: instructions() },
                              s().revision
                            )
                          }
                        >
                          Save guidance
                        </button>
                        <button type="button" disabled={busy()} onClick={() => openDialog("clear")}>
                          Clear guidance
                        </button>
                      </div>
                    </section>
                  </>
                )}
              </Show>
            </Show>
          </main>
        </div>
      </Show>
      <Show when={dialog()}>
        <dialog
          aria-labelledby="action-title"
          ref={(element) =>
            queueMicrotask(() => {
              if (element.isConnected) element.showModal();
            })
          }
          onCancel={closeDialog}
          onClose={closeDialog}
        >
          <h2 id="action-title">
            {
              (
                {
                  add: "Add repository",
                  create: "Create workspace",
                  edit: "Edit repository",
                  unregister: "Unregister repository",
                  clear: "Clear guidance",
                  stop: "Stop manager",
                  signout: "Sign out",
                } as Record<string, string>
              )[dialog()]
            }
          </h2>
          <Show when={selected()}>
            <p>{snapshot()?.repositories.find((repo) => repo.handle === selected())?.id}</p>
          </Show>
          <Show when={dialogError()}>
            <p class="notice" role="alert">
              {dialogError()}
            </p>
          </Show>
          <Show when={dialog() === "add"}>
            <p>
              Records the remote only. Nothing is cloned or fetched until a workspace uses it. A
              clone path is read once for its remote URL and is not changed.
            </p>
            <label for="source">Remote URL or clone path</label>
            <input
              id="source"
              aria-invalid={!!fieldErrors().source}
              aria-describedby={fieldErrors().source ? "source-error" : undefined}
              value={source()}
              onInput={(e) => setSource(e.currentTarget.value)}
            />
            <Show when={fieldErrors().source}>
              <p id="source-error" role="alert">
                {fieldErrors().source}
              </p>
            </Show>
            <label for="repo-id">Repository id (optional)</label>
            <input
              id="repo-id"
              value={repoId()}
              onInput={(e) => setRepoId(e.currentTarget.value)}
            />
            <label for="remote">Remote name (optional)</label>
            <input
              id="remote"
              value={remoteName()}
              onInput={(e) => setRemoteName(e.currentTarget.value)}
            />
            <p>Specify a remote when a clone path has more than one.</p>
            <label for="base">Default base branch (optional)</label>
            <input
              id="base"
              value={baseBranch()}
              onInput={(e) => setBaseBranch(e.currentTarget.value)}
            />
            <label for="tags">Tags, separated by commas (optional)</label>
            <input id="tags" value={tags()} onInput={(e) => setTags(e.currentTarget.value)} />
          </Show>
          <Show when={dialog() === "create"}>
            <p>
              Worktrees and guidance will be created under {createRoot()}. Creating fetches the
              latest base from each remote unless offline is selected.
            </p>
            <label for="create-ticket">Ticket</label>
            <input
              id="create-ticket"
              value={createTicket()}
              onInput={(e) => setCreateTicket(e.currentTarget.value)}
            />
            <label for="create-type">Branch type</label>
            <input
              id="create-type"
              value={createType()}
              onInput={(e) => setCreateType(e.currentTarget.value)}
            />
            <fieldset class="create-repos">
              <legend>Repositories</legend>
              <For each={createRepos()}>
                {(r) => (
                  <label>
                    <input
                      type="checkbox"
                      checked={createSelected().includes(r.handle)}
                      onChange={(e) =>
                        setCreateSelected((old) =>
                          e.currentTarget.checked
                            ? [...old, r.handle]
                            : old.filter((h) => h !== r.handle)
                        )
                      }
                    />{" "}
                    {r.id}
                  </label>
                )}
              </For>
            </fieldset>
            <label for="create-tags">Require tags, separated by commas (optional)</label>
            <input
              id="create-tags"
              value={createTags()}
              onInput={(e) => setCreateTags(e.currentTarget.value)}
            />
            <details>
              <summary>Base and branch options</summary>
              <label for="create-branch">Exact branch (optional, replaces the branch type)</label>
              <input
                id="create-branch"
                value={createBranch()}
                onInput={(e) => setCreateBranch(e.currentTarget.value)}
              />
              <label for="create-base">Base branch (optional)</label>
              <input
                id="create-base"
                value={createBase()}
                onInput={(e) => setCreateBase(e.currentTarget.value)}
              />
              <p>Without a base, each repository uses its default base or the remote HEAD.</p>
              <label>
                <input
                  type="checkbox"
                  checked={createOffline()}
                  onChange={(e) => setCreateOffline(e.currentTarget.checked)}
                />{" "}
                Offline: start from bases fetched earlier
              </label>
            </details>
          </Show>
          <Show when={dialog() === "edit"}>
            <p>Changes apply to future workspaces. Existing workspaces keep their bases.</p>
            <label for="edit-base">Default base branch (empty follows the remote HEAD)</label>
            <input
              id="edit-base"
              value={baseBranch()}
              onInput={(e) => setBaseBranch(e.currentTarget.value)}
            />
            <label for="tags">Tags, separated by commas</label>
            <input id="tags" value={tags()} onInput={(e) => setTags(e.currentTarget.value)} />
          </Show>
          <Show when={dialog() === "unregister"}>
            <p>
              Unregistering keeps the repository store, its branches and objects. A repository used
              by a workspace cannot be unregistered.
            </p>
          </Show>
          <Show when={dialog() === "stop"}>
            <p>Stop the manager and drain active work?</p>
          </Show>
          <Show when={busy() && operation()?.id && dialog() !== "stop" && dialog() !== "signout"}>
            <div class="actions">
              <button
                type="button"
                onClick={async () => {
                  try {
                    await follow(await api.cancel(operation()!.id));
                  } catch (e) {
                    setDialogError(message(e));
                  }
                }}
              >
                Cancel operation
              </button>
              <button type="button" onClick={() => openDialog("stop")}>
                Stop manager
              </button>
            </div>
          </Show>
          <div class="dialog-actions">
            <button type="button" onClick={closeDialog}>
              {busy() ? "Close dialog" : "Cancel"}
            </button>
            <button
              type="button"
              class="primary"
              disabled={busy() && dialog() !== "stop" && dialog() !== "signout"}
              onClick={async () => {
                const d = dialog();
                const optional = (value: string) => value.trim() || undefined;
                if (d === "create") {
                  const branch = optional(createBranch());
                  void submit({
                    kind: "create-workspace",
                    ticket: createTicket().trim(),
                    selection: { handles: createSelected(), tags: list(createTags()) },
                    ...(branch ? { branch } : { type: optional(createType()) }),
                    base: optional(createBase()),
                    offline: createOffline(),
                  });
                } else if (d === "add")
                  void submit({
                    kind: "add-repository",
                    source: source().trim(),
                    id: optional(repoId()),
                    remote: optional(remoteName()),
                    base: optional(baseBranch()),
                    tags: list(tags()),
                  });
                else if (d === "edit") {
                  const repo = snapshot()?.repositories.find((r) => r.handle === selected());
                  const old = repo?.tags ?? [];
                  const next = list(tags());
                  const base = baseBranch().trim();
                  const changed = base !== (repo?.baseBranch ?? "");
                  void submit({
                    kind: "set-repository",
                    handle: selected(),
                    ...(changed && base ? { base } : {}),
                    clearBase: changed && !base,
                    add: next.filter((t) => !old.includes(t)),
                    remove: old.filter((t) => !next.includes(t)),
                  });
                } else if (d === "clear")
                  void submit({ kind: "clear-instructions" }, settings()?.revision);
                else if (d === "unregister")
                  void submit({ kind: "unregister", handle: selected() });
                else if (d === "signout") {
                  try {
                    await api.signOut();
                  } catch {}
                  forgetSession();
                  setSession(false);
                  closeDialog();
                } else if (d === "stop") {
                  closeDialog();
                  setBusy(true);
                  setOperation({ id: "", state: "draining", message: "Stopping manager..." });
                  try {
                    await api.stop();
                  } catch {
                    setError("Manager stop was requested. The response was lost.");
                  }
                }
              }}
            >
              Confirm
            </button>
          </div>
        </dialog>
      </Show>
    </>
  );
}
function Brand() {
  return (
    <strong class="brand">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 22V3" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
        <path class="flag" d="M6 3.5h12l-3 4 3 4H6z" />
      </svg>
      Outpost
    </strong>
  );
}
function recorded(workspace: Workspace) {
  return workspace.state === "recorded" ? workspace : undefined;
}
function workspaceSummary(workspace: Workspace) {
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
    ? ` · ${c.staged} staged, ${c.unstaged} unstaged, ${c.untracked} untracked, ${c.conflicted} conflicts`
    : "";
  return `${m.id} (${m.state}): worktree ${m.worktree}${m.worktree === "present" ? `, ${branch}` : ""}${changes}`;
}
function SnapshotNotice(props: { snapshot: Snapshot | undefined; stale: string }) {
  return (
    <>
      <Show when={props.stale}>
        <div class="notice" role="alert">
          Could not update recorded metadata.{" "}
          {props.snapshot && `Last observed ${props.snapshot.observedAt}.`} {props.stale}
        </div>
      </Show>
      <Show when={props.snapshot && props.snapshot.state !== "ok"}>
        <div class="notice">
          {props.snapshot?.state === "uninitialized"
            ? "Nothing is recorded in this Outpost home yet. Adding a repository or saving a setting creates its metadata."
            : `${props.snapshot?.notice ?? "Recorded state cannot be used."} The manager will not change this state.`}
        </div>
      </Show>
    </>
  );
}
render(() => <App />, document.getElementById("root")!);

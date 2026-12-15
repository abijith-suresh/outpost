import { createEffect, createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import {
  ApiError,
  api,
  consumeProof,
  errorMessage,
  fetchSnapshotPages,
  onSessionExpired,
  pair,
  type RecordedWorkspace,
  type Repository,
  type WorkspaceStatus,
} from "./api";
import {
  AddRepositoryDialog,
  CreateWorkspaceDialog,
  type DialogKind,
  EditRepositoryDialog,
  InfoDialog,
} from "./dialogs";
import { type Place, type Problem, ProblemAt, type Toast, Toasts } from "./feedback";
import { createInventory, type Section } from "./inventory";
import { createOperations } from "./operations";
import { createRepositoryList, RepositoriesView } from "./repositories";
import { createSettingsState, SettingsView } from "./settings";
import { type Appearance, Brand, MobileHeader, Sidebar } from "./shell";
import { WorkspacesView } from "./workspaces";
import "./style.css";

const NEW_LINK = "Run outpost ui for a new link.";

function App() {
  const [session, setSession] = createSignal(false),
    [stopped, setStopped] = createSignal(false),
    [section, setSection] = createSignal<Section>("repositories");
  // Appearance and layout choices last for this page only: nothing is written to browser storage.
  const [appearance, setAppearance] = createSignal<Appearance>("system"),
    [collapsed, setCollapsed] = createSignal(false),
    [menu, setMenu] = createSignal(false);
  const [problem, setProblem] = createSignal<Problem>(),
    [dialogError, setDialogError] = createSignal<Omit<Problem, "place">>(),
    [toasts, setToasts] = createSignal<Toast[]>([]);
  const [dialog, setDialog] = createSignal<DialogKind | "">(""),
    [selected, setSelected] = createSignal(""),
    [dialogRevision, setDialogRevision] = createSignal<string>();
  const [status, setStatus] = createSignal<WorkspaceStatus>(),
    [statusRevision, setStatusRevision] = createSignal("");
  const [createData, setCreateData] = createSignal<{
    repos: Repository[];
    root: string;
  }>();

  const settingsState = createSettingsState();
  const inventory = createInventory({
    section,
    session,
    stopped,
    dialog: () => dialog(),
    // Untracked: loading reads and writes the settings signals, which must not re-run the poller.
    onEnteredSettings: () => settingsState.loadIfUnedited(),
  });
  const repoList = createRepositoryList();
  const snapshot = inventory.snapshot;
  const repoById = (handle: string) =>
    snapshot()?.repositories.find((repo) => repo.handle === handle);
  const writable = () => !!snapshot() && snapshot()?.state !== "invalid";

  let toastId = 0;
  const notify = (text: string) => setToasts((old) => [...old.slice(-2), { id: ++toastId, text }]);
  const dismissToast = (id: number) => setToasts((old) => old.filter((t) => t.id !== id));
  const fail = (text: string, place: Place = "page", action?: Problem["action"]) =>
    setProblem({ text, place, ...(action ? { action } : {}) });
  const clearProblemFor = (place: Place) => {
    if (problem()?.place === place || problem()?.place === "page") setProblem(undefined);
  };
  async function copyPath(value: string | undefined) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      notify("Copied.");
    } catch {
      fail("Clipboard unavailable. Select the recorded value and copy it manually.");
    }
  }

  const operations = createOperations({
    session,
    snapshot,
    dialog: () => dialog(),
    dialogRevision,
    detail: inventory.detail,
    failInDialog: setDialogError,
    settingsDraft: (field) =>
      field === "root" ? settingsState.path() : settingsState.instructions(),
    load: inventory.load,
    loadSettings: settingsState.loadSettings,
    closeDialog,
    reloadDialog,
    fail,
    clearProblemFor,
    notify,
    repoName: (handle) => repoById(handle)?.id,
    onStatus: (value, revision) => {
      setStatus(value);
      setStatusRevision(revision);
    },
  });
  const { busy, operation, active } = operations;

  createEffect(() => {
    const choice = appearance();
    if (choice === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = choice;
  });

  /** After a stale refusal: fetch the latest revision and, for edits, the latest saved values. */
  async function reloadDialog() {
    try {
      const latest = await api.snapshot("repositories");
      inventory.setSnapshot(latest);
      setDialogRevision(latest.revision);
      if (dialog() === "edit") {
        const repo = latest.repositories.find((r) => r.handle === selected());
        setDialogError({
          text: repo
            ? "Loaded the latest saved values. Reapply your change and save."
            : "This repository is no longer registered.",
        });
      } else setDialogError({ text: "Reloaded. Review and confirm again." });
    } catch (e) {
      setDialogError({ text: errorMessage(e) });
    }
  }

  let dialogTrigger: HTMLElement | undefined;
  let main: HTMLElement | undefined;
  function openDialog(kind: DialogKind, handle = "") {
    setDialogRevision(snapshot()?.revision ?? settingsState.settings()?.revision);
    dialogTrigger =
      document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    const mobileTrigger = dialogTrigger
      ?.closest(".repository-actions")
      ?.querySelector<HTMLButtonElement>(".mobile-actions-toggle");
    if (mobileTrigger?.getClientRects().length) dialogTrigger = mobileTrigger;
    repoList.setRepoActions("");
    setMenu(false);
    setSelected(handle);
    setDialogError(undefined);
    setDialog(kind);
  }
  function closeDialog() {
    // A refresh can re-render the row that opened the dialog, so find its replacement by key.
    const key = dialogTrigger?.dataset.focusKey;
    queueMicrotask(() => {
      const target = dialogTrigger?.isConnected
        ? dialogTrigger
        : key
          ? document.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(key)}"]`)
          : null;
      // When the row is gone (unregistered), keep focus in the page rather than on <body>.
      (target ?? (key ? main : undefined))?.focus();
    });
    setDialog("");
  }

  async function openCreate() {
    try {
      const page = await fetchSnapshotPages("repositories", {
        stable: {
          maxItems: 128,
          message: "Repository list changed or exceeds the selection limit. Use the CLI.",
        },
      });
      const revision = page.revision;
      const repos = page.repositories;
      const current = await api.settings();
      if (current.revision !== revision || page.state === "invalid")
        throw new Error("Recorded state changed. Reload and try again.");
      setCreateData({ repos, root: current.worktreesRoot });
      openDialog("create");
      setDialogRevision(revision);
    } catch (e) {
      fail(errorMessage(e));
    }
  }

  function openWorkspace(workspace: RecordedWorkspace) {
    setStatus(undefined);
    inventory.setDetail(workspace);
  }

  async function stopManager() {
    if (busy()) return;
    closeDialog();
    try {
      await api.stop();
      setStopped(true);
    } catch (e) {
      fail(
        e instanceof ApiError
          ? e.message
          : "The stop request got no answer. The manager may already be stopping."
      );
    }
  }

  const repair = () => {
    const proof = consumeProof();
    if (proof)
      void pair(proof)
        .then(() => {
          setProblem(undefined);
          setSession(true);
        })
        .catch((e) => fail(errorMessage(e)));
  };
  const expired = () => {
    setSession(false);
    settingsState.setSettings(undefined);
    operations.clearBusy();
    fail(`This page is no longer paired with the manager. ${NEW_LINK}`);
  };
  window.addEventListener("hashchange", repair);
  onSessionExpired(expired);
  repair();

  function go(item: Section) {
    setSection(item);
    setMenu(false);
  }

  const dialogProgress = () =>
    busy() && dialog() !== "stop"
      ? operation()?.state === "draining"
        ? "Cancelling…"
        : operations.progressLabel(active())
      : undefined;
  const dialogBusyProps = () => ({
    busy: busy(),
    error: dialogError(),
    progress: dialogProgress(),
    onClose: closeDialog,
    onSubmit: (input: Parameters<typeof operations.submit>[0]) => void operations.submit(input),
  });

  return (
    <>
      <Show
        when={session() && !stopped()}
        fallback={
          <main class="pair">
            <Brand />
            <Show
              when={stopped()}
              fallback={
                <>
                  <h1>Connect to the manager</h1>
                  <p>Open this page from a pairing link. Each link pairs one page. {NEW_LINK}</p>
                </>
              }
            >
              <h1>Manager stopped</h1>
              <p>
                The manager is shutting down. It exits after any action still in progress ends. Your
                repositories, workspaces and settings stay as they are.
              </p>
              <p>You can close this tab. Start the manager again from Outpost when you need it.</p>
            </Show>
            <Show when={problem()}>
              {(p) => (
                <p class="notice" role="alert">
                  {p().text}
                </p>
              )}
            </Show>
          </main>
        }
      >
        <div class="shell" classList={{ collapsed: collapsed() }}>
          <button type="button" class="skip" onClick={() => main?.focus()}>
            Skip to content
          </button>
          <Sidebar
            section={section()}
            collapsed={collapsed()}
            appearance={appearance()}
            onGo={go}
            onToggleCollapsed={() => setCollapsed(!collapsed())}
            onAppearance={setAppearance}
            onStop={() => openDialog("stop")}
          />
          <MobileHeader
            section={section()}
            collapsed={collapsed()}
            appearance={appearance()}
            menu={menu()}
            dialogOpen={!!dialog()}
            onGo={go}
            onAppearance={setAppearance}
            onStop={() => openDialog("stop")}
            onMenuChange={setMenu}
          />
          <main ref={main} tabindex="-1">
            <ProblemAt place="page" problem={problem()} onDismiss={() => setProblem(undefined)} />
            <Show
              when={
                busy() &&
                !dialog() &&
                operations.placeOf(active()!) === "page" &&
                active()?.kind !== "inspect-workspace"
              }
            >
              <div class="progress" role="status">
                <span class="spinner" aria-hidden="true" />
                <span>
                  {operation()?.state === "draining"
                    ? "Cancelling…"
                    : operations.progressLabel(active())}
                </span>
                <Show
                  when={
                    operation()?.id &&
                    (operation()?.state === "running" || operation()?.state === "accepted")
                  }
                >
                  <button type="button" onClick={() => void operations.cancelActive()}>
                    Cancel
                  </button>
                </Show>
              </div>
            </Show>
            <Show when={section() === "repositories"}>
              <RepositoriesView
                snapshot={snapshot()}
                stale={inventory.stale()}
                writable={writable()}
                busy={busy()}
                list={repoList}
                onAdd={() => openDialog("add")}
                onEdit={(repo) => openDialog("edit", repo.handle)}
                onUnregister={(repo) => openDialog("unregister", repo.handle)}
                onRetry={() => void inventory.load()}
                onLoadMore={() => void inventory.load(snapshot()?.nextCursor || undefined)}
                onCopy={(value) => void copyPath(value)}
              />
            </Show>
            <Show when={section() === "workspaces"}>
              <WorkspacesView
                snapshot={snapshot()}
                stale={inventory.stale()}
                writable={writable()}
                busy={busy()}
                activeKind={active()?.kind}
                detail={inventory.detail()}
                status={status()}
                statusRevision={statusRevision()}
                onCreate={() => void openCreate()}
                onOpen={openWorkspace}
                onCloseDetail={() => inventory.setDetail(undefined)}
                onCheck={(workspace) => {
                  setStatus(undefined);
                  void operations.submit(
                    { kind: "inspect-workspace", handle: workspace.handle },
                    { revision: snapshot()?.revision }
                  );
                }}
                onRetry={() => void inventory.load()}
                onLoadMore={() => void inventory.load(snapshot()?.nextCursor || undefined)}
                onCopy={(value) => void copyPath(value)}
              />
            </Show>
            <Show when={section() === "settings"}>
              <SettingsView
                state={settingsState}
                problem={problem()}
                busy={busy()}
                activeKind={active()?.kind}
                onDismissProblem={() => setProblem(undefined)}
                submit={operations.submit}
                onRemoveGuidance={() => openDialog("clear")}
              />
            </Show>
          </main>
        </div>
      </Show>
      <Toasts toasts={toasts()} onDismiss={dismissToast} />
      <Show when={dialog() === "add"}>
        <AddRepositoryDialog {...dialogBusyProps()} />
      </Show>
      <Show when={dialog() === "create" ? createData() : undefined}>
        {(data) => (
          <CreateWorkspaceDialog
            {...dialogBusyProps()}
            repos={data().repos}
            root={data().root}
            onError={(text) => setDialogError({ text })}
          />
        )}
      </Show>
      {/* Remounted on reload so the edit form restarts from the latest saved values. */}
      <Show when={dialog() === "edit" ? dialogRevision() : undefined} keyed>
        <Show
          when={repoById(selected())}
          fallback={
            <InfoDialog
              kind="edit"
              busy={busy()}
              error={dialogError()}
              progress={dialogProgress()}
              submitDisabled
              onClose={closeDialog}
              onConfirm={() => {}}
            >
              <></>
            </InfoDialog>
          }
        >
          {(repo) => <EditRepositoryDialog {...dialogBusyProps()} repo={repo()} />}
        </Show>
      </Show>
      <Show when={dialog() === "unregister"}>
        <InfoDialog
          kind="unregister"
          busy={busy()}
          subject={repoById(selected())?.id}
          error={dialogError()}
          progress={dialogProgress()}
          onClose={closeDialog}
          onConfirm={() => void operations.submit({ kind: "unregister", handle: selected() })}
        >
          <p>
            Unregistering keeps the repository store, its branches and objects. A repository used by
            a workspace cannot be unregistered.
          </p>
        </InfoDialog>
      </Show>
      <Show when={dialog() === "clear"}>
        <InfoDialog
          kind="clear"
          busy={busy()}
          error={dialogError()}
          progress={dialogProgress()}
          onClose={closeDialog}
          onConfirm={() =>
            void operations.submit(
              { kind: "clear-instructions" },
              { revision: settingsState.settings()?.revision }
            )
          }
        >
          <p>
            Workspaces created from now on will not include this guidance. Existing workspaces keep
            their AGENTS.md as it is.
          </p>
        </InfoDialog>
      </Show>
      <Show when={dialog() === "stop"}>
        <InfoDialog
          kind="stop"
          busy={busy()}
          error={dialogError()}
          onClose={closeDialog}
          onConfirm={() => void stopManager()}
        >
          <p>
            Stopping shuts down this local manager and closes this page's connection. Your
            repositories, workspaces and settings stay as they are.
          </p>
          <Show
            when={busy()}
            fallback={<p>The manager exits after any action still in progress ends.</p>}
          >
            <p class="notice warn">
              An action from this page is still running. Wait for it to finish before stopping.
            </p>
          </Show>
        </InfoDialog>
      </Show>
    </>
  );
}

render(() => <App />, document.getElementById("root")!);

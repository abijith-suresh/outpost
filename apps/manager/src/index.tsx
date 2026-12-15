import { createEffect, createSignal, For, onCleanup, onMount, Show, untrack } from "solid-js";
import { render } from "solid-js/web";
import {
  ApiError,
  api,
  consumeProof,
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
import { BranchPicker, type BranchTarget } from "./branches";
import { Icon, type IconName } from "./icons";
import { createTagField, TagInput } from "./tags";
import "./style.css";

type Section = "repositories" | "workspaces" | "settings";
type Appearance = "system" | "light" | "dark";
/** Where a problem is shown: next to the setting it concerns, or at the top of the page. */
type Place = "page" | "root" | "guidance";
type Problem = { text: string; place: Place; action?: { label: string; run: () => void } };
type Toast = { id: number; text: string };

const SECTIONS: ReadonlyArray<{ id: Section; label: string; icon: IconName }> = [
  { id: "repositories", label: "Repositories", icon: "repositories" },
  { id: "workspaces", label: "Workspaces", icon: "workspaces" },
  { id: "settings", label: "Settings", icon: "settings" },
];
const PENDING: ReadonlyArray<Operation["state"]> = [
  "submitting",
  "accepted",
  "running",
  "draining",
];
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Confirm button text for each dialog: idle, then while its action runs. */
const CONFIRM: Record<string, readonly [string, string]> = {
  add: ["Add repository", "Adding…"],
  create: ["Create workspace", "Creating…"],
  edit: ["Save changes", "Saving…"],
  unregister: ["Unregister", "Unregistering…"],
  clear: ["Remove guidance", "Removing…"],
  stop: ["Stop manager", "Stop manager"],
};
const NEW_LINK = "Run outpost ui for a new link.";

function App() {
  const [session, setSession] = createSignal(false),
    [stopped, setStopped] = createSignal(false),
    [section, setSection] = createSignal<Section>("repositories");
  // Appearance and layout choices last for this page only: nothing is written to browser storage.
  const [appearance, setAppearance] = createSignal<Appearance>("system"),
    [collapsed, setCollapsed] = createSignal(false),
    [menu, setMenu] = createSignal(false);
  const [snapshot, setSnapshot] = createSignal<Snapshot>(),
    [stale, setStale] = createSignal(""),
    [problem, setProblem] = createSignal<Problem>(),
    [toasts, setToasts] = createSignal<Toast[]>([]);
  const [detail, setDetail] = createSignal<RecordedWorkspace>(),
    [settings, setSettings] = createSignal<Settings>(),
    [settingsLoadError, setSettingsLoadError] = createSignal(""),
    [dialog, setDialog] = createSignal("");
  const [status, setStatus] = createSignal<WorkspaceStatus>(),
    [statusRevision, setStatusRevision] = createSignal("");
  const [createRepos, setCreateRepos] = createSignal<Repository[]>([]),
    [createSelected, setCreateSelected] = createSignal<string[]>([]),
    [createTicket, setCreateTicket] = createSignal(""),
    [createType, setCreateType] = createSignal("feat"),
    [createBase, setCreateBase] = createSignal(""),
    [createBranch, setCreateBranch] = createSignal(""),
    [createOffline, setCreateOffline] = createSignal(false),
    [createRoot, setCreateRoot] = createSignal("");
  const createTags = createTagField(),
    addTags = createTagField(),
    editTags = createTagField();
  const [selected, setSelected] = createSignal(""),
    [source, setSource] = createSignal(""),
    [repoId, setRepoId] = createSignal(""),
    [remoteName, setRemoteName] = createSignal(""),
    [baseBranch, setBaseBranch] = createSignal(""),
    [path, setPath] = createSignal(""),
    [instructions, setInstructions] = createSignal("");
  const [operation, setOperation] = createSignal<Operation>(),
    [active, setActive] = createSignal<OperationInput>(),
    [busy, setBusy] = createSignal(false),
    [cancelling, setCancelling] = createSignal(false);
  const [search, setSearch] = createSignal("");
  const [tagFilter, setTagFilter] = createSignal("");
  const [groupTags, setGroupTags] = createSignal(false);
  const [repoDetail, setRepoDetail] = createSignal("");
  const [repoActions, setRepoActions] = createSignal("");
  const [fieldErrors, setFieldErrors] = createSignal<{ source?: string }>({});
  const [dialogError, setDialogError] = createSignal<Omit<Problem, "place">>();
  const [dialogRevision, setDialogRevision] = createSignal<string>();
  const writable = () => !!snapshot() && snapshot()?.state !== "invalid";
  // Tags are stored lowercase, so filter terms are lowercased to match.
  const list = (value: string) =>
    value
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
  const repoById = (handle: string) =>
    snapshot()?.repositories.find((repo) => repo.handle === handle);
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
  createEffect(() => {
    const choice = appearance();
    if (choice === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = choice;
  });

  /* ---------- Feedback ---------- */

  let toastId = 0;
  const notify = (text: string) => setToasts((old) => [...old.slice(-2), { id: ++toastId, text }]);
  const dismissToast = (id: number) => setToasts((old) => old.filter((toast) => toast.id !== id));
  const fail = (text: string, place: Place = "page", action?: Problem["action"]) =>
    setProblem({ text, place, ...(action ? { action } : {}) });
  const message = (e: unknown) => (e instanceof Error ? e.message : "Request failed.");
  async function copyPath(value: string | undefined) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      notify("Copied.");
    } catch {
      fail("Clipboard unavailable. Select the recorded value and copy it manually.");
    }
  }

  /* ---------- Recorded inventory ---------- */

  let loadedPages = 1;
  let controller: AbortController | undefined;
  let disposed = false;
  async function load(cursor?: string) {
    if (section() === "settings" || !session() || stopped()) return;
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
    const halted = stopped();
    controller?.abort();
    setSnapshot(undefined);
    loadedPages = 1;
    setDetail(undefined);
    let cancelled = false;
    let scheduled: number | undefined;
    onCleanup(() => {
      cancelled = true;
      if (scheduled !== undefined) clearTimeout(scheduled);
      controller?.abort();
    });
    if (!paired || halted) return;
    if (view === "settings") {
      // Untracked: loading reads and writes settings(), which must not re-run this effect.
      // Unsaved edits keep the revision they were made against, so a change made elsewhere
      // meanwhile is refused on save rather than silently overwritten.
      untrack(() => {
        if (!settings() || (!rootChanged() && !guidanceChanged())) void loadSettings();
      });
      return;
    }
    const tick = async () => {
      if (cancelled) return;
      if (document.visibilityState === "visible" && !untrack(dialog)) await load();
      if (!cancelled) scheduled = window.setTimeout(tick, 5000);
    };
    void tick();
  });
  const visibility = () => {
    if (stopped()) return;
    if (document.visibilityState === "hidden") controller?.abort();
    else void load();
  };
  document.addEventListener("visibilitychange", visibility);
  onCleanup(() => {
    disposed = true;
    controller?.abort();
    document.removeEventListener("visibilitychange", visibility);
  });

  /* ---------- Pairing ---------- */

  const repair = () => {
    const proof = consumeProof();
    if (proof)
      void pair(proof)
        .then(() => {
          setProblem(undefined);
          setSession(true);
        })
        .catch((e) => fail(message(e)));
  };
  const expired = () => {
    setSession(false);
    setSettings(undefined);
    setBusy(false);
    fail(`This page is no longer paired with the manager. ${NEW_LINK}`);
  };
  window.addEventListener("hashchange", repair);
  window.addEventListener("outpost:session-expired", expired);
  onCleanup(() => {
    window.removeEventListener("hashchange", repair);
    window.removeEventListener("outpost:session-expired", expired);
  });
  repair();

  /* ---------- Settings ---------- */

  /**
   * Fields the user has not edited follow the latest saved value; edited fields keep their text.
   * After a save, `saved` names the field and the text it held when submitted: the field shows
   * the stored value unless the user typed something newer while the save was in flight.
   */
  async function loadSettings(saved?: { field: "root" | "guidance"; draft: string }) {
    try {
      const previous = settings();
      const latest = await api.settings();
      setSettings(latest);
      setSettingsLoadError("");
      const after = (field: "root" | "guidance", draft: string) =>
        saved?.field === field && draft === saved.draft;
      if (!previous || after("root", path()) || path() === previous.worktreesRoot)
        setPath(latest.worktreesRoot);
      if (
        !previous ||
        after("guidance", instructions()) ||
        instructions() === previous.extraInstructions
      )
        setInstructions(latest.extraInstructions);
    } catch (e) {
      setSettingsLoadError(message(e));
    }
  }
  const rootChanged = () => !!settings() && path().trim() !== settings()?.worktreesRoot;
  const guidanceChanged = () => !!settings() && instructions() !== settings()?.extraInstructions;
  const separator = (root: string) => (/^[A-Za-z]:\\|^\\\\/.test(root) ? "\\" : "/");
  const exampleRoot = () => {
    const draft = path().trim();
    const root = /^(?:[A-Za-z]:[\\/]|[\\/])/.test(draft)
      ? draft
      : (settings()?.worktreesRoot ?? "");
    return root.replace(/[\\/]+$/, "");
  };

  /* ---------- Operations ---------- */

  function progressLabel(input: OperationInput | undefined) {
    const repo = (handle: string) => repoById(handle)?.id ?? "repository";
    switch (input?.kind) {
      case "add-repository":
        return input.base
          ? `Checking ${input.base} on the remote and adding the repository…`
          : "Adding repository…";
      case "set-repository":
        return input.base
          ? `Checking ${input.base} on the remote and saving ${repo(input.handle)}…`
          : `Saving changes to ${repo(input.handle)}…`;
      case "unregister":
        return `Unregistering ${repo(input.handle)}…`;
      case "create-workspace":
        return input.offline
          ? `Creating ${input.ticket} from bases fetched earlier…`
          : `Creating ${input.ticket}: fetching the latest bases and adding worktrees…`;
      case "inspect-workspace":
        return "Checking workspace status…";
      case "set-future-root":
        return "Saving worktrees root…";
      case "set-instructions":
        return "Saving guidance…";
      case "clear-instructions":
        return "Removing guidance…";
      default:
        return "Working…";
    }
  }
  const placeOf = (input: OperationInput): Place =>
    input.kind === "set-future-root"
      ? "root"
      : input.kind === "set-instructions" || input.kind === "clear-instructions"
        ? "guidance"
        : "page";

  /**
   * Polls until the action settles. The first check comes almost at once so quick edits finish
   * without a fixed wait; the interval then doubles up to one second for long actions.
   */
  async function settle(op: Operation) {
    let delay = 40;
    while (PENDING.includes(op.state) && !disposed) {
      await wait(delay);
      delay = Math.min(delay * 2, 1000);
      try {
        op = await api.operation(op.id);
      } catch {
        return {
          ...op,
          state: "unknown",
          message: "Lost contact with the manager, so the outcome is unknown.",
        } satisfies Operation;
      }
      if (operation()?.id === op.id) setOperation(op);
    }
    return op;
  }

  /** Reports a refusal where the user is looking: inside the open dialog or next to the setting. */
  function refuse(text: string, input: OperationInput, inDialog: string, code?: string) {
    const baseField = input.kind === "add-repository" ? "base" : "edit-base";
    const action =
      code === "stale-state"
        ? inDialog
          ? { label: "Reload latest values", run: () => void reloadDialog() }
          : { label: "Reload settings", run: () => void loadSettings() }
        : code === "fetch-failed" && inDialog
          ? { label: "Retry", run: () => void submit(input) }
          : code === "base-missing" && inDialog
            ? {
                label: "Choose another branch",
                run: () => document.getElementById(baseField)?.focus(),
              }
            : undefined;
    if (inDialog && dialog() === inDialog) setDialogError({ text, ...(action ? { action } : {}) });
    else fail(text, placeOf(input), action);
  }

  async function finish(input: OperationInput, op: Operation, inDialog: string) {
    setBusy(false);
    // An expired pairing already explains itself; a lost poll must not replace that message.
    if (!session()) return;
    const userCancelled = cancelling();
    setCancelling(false);
    if (op.state === "succeeded") {
      if (input.kind === "inspect-workspace" && op.result?.kind === "workspace-status") {
        if (input.handle === detail()?.handle) {
          setStatus(op.result);
          setStatusRevision(activeRevision);
        }
      } else if (placeOf(input) !== "page")
        await loadSettings({ field: placeOf(input) as "root", draft: submittedDraft });
      else await load();
      setOperation(undefined);
      if (inDialog && dialog() === inDialog) closeDialog();
      const result = op.result;
      if (result?.kind === "workspace-created")
        notify(
          `Created ${result.ticket} on ${result.branch} with ${result.memberCount} ${result.memberCount === 1 ? "repository" : "repositories"}.`
        );
      else if (input.kind !== "inspect-workspace") notify(op.message ?? "Done.");
      return;
    }
    if (placeOf(input) === "page") void load();
    if (op.state === "failed") {
      setOperation(undefined);
      if (userCancelled && /cancel/i.test(op.message ?? "")) {
        notify(op.message ?? "Cancelled.");
        return;
      }
      refuse(
        op.message ?? "The action was refused. Nothing was changed.",
        input,
        inDialog,
        op.reason
      );
      return;
    }
    // Unknown: never retried automatically. The user checks the outcome deliberately.
    setOperation(op);
    if (inDialog && dialog() === inDialog) closeDialog();
    fail(
      `${op.message ?? "The outcome is unknown."} Check the outcome before trying again.`,
      "page",
      { label: "Check outcome", run: () => void checkOutcome(input, op.id) }
    );
  }

  async function checkOutcome(input: OperationInput, id: string) {
    setProblem(undefined);
    try {
      const op = await api.operation(id);
      setOperation(op);
      if (PENDING.includes(op.state)) setBusy(true);
      await finish(input, await settle(op), "");
    } catch (e) {
      fail(message(e), "page", { label: "Check outcome", run: () => void checkOutcome(input, id) });
    }
  }

  let activeRevision = "";
  /** The settings field's text when its save was submitted. */
  let submittedDraft = "";
  async function submit(
    input: OperationInput,
    revision = dialogRevision() ?? snapshot()?.revision
  ) {
    if (!revision || busy()) return;
    const inDialog = dialog();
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
      let issue = "";
      if (!input.ticket.trim()) issue = "Enter a ticket.";
      else if (!input.type && !input.branch) issue = "Enter a branch type or an exact branch.";
      else if (!input.selection.handles.length && !input.selection.tags.length)
        issue = "Select repositories or enter tags.";
      else if (!matches.length) issue = "No repositories match the selection and tags.";
      if (issue) {
        setDialogError({ text: issue });
        return;
      }
    }
    setDialogError(undefined);
    if (problem()?.place === placeOf(input) || problem()?.place === "page") setProblem(undefined);
    const requestId = crypto.randomUUID();
    setActive(input);
    activeRevision = revision;
    submittedDraft = placeOf(input) === "root" ? path() : instructions();
    setOperation({ id: requestId, state: "submitting" });
    setBusy(true);
    let op: Operation;
    try {
      op = await api.submit(revision, input, requestId);
    } catch (e) {
      if (e instanceof ApiError) {
        setBusy(false);
        setOperation(undefined);
        refuse(e.message, input, inDialog, e.code);
        return;
      }
      if (e instanceof UnknownOperationFailure) {
        await finish(input, { id: e.requestId, state: "unknown", message: e.message }, inDialog);
        return;
      }
      setBusy(false);
      setOperation(undefined);
      refuse(message(e), input, inDialog);
      return;
    }
    setOperation(op);
    // Creating can take a while, so it continues on the page. Quick actions finish in the dialog.
    if (input.kind === "create-workspace" && dialog() === inDialog) closeDialog();
    await finish(input, await settle(op), inDialog);
  }
  async function cancelActive() {
    const op = operation();
    if (!op?.id) return;
    setCancelling(true);
    try {
      const latest = await api.cancel(op.id);
      if (operation()?.id === latest.id) setOperation(latest);
    } catch (e) {
      setCancelling(false);
      fail(message(e));
    }
  }

  /* ---------- Dialogs ---------- */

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
      const current = await api.settings();
      if (current.revision !== revision || page.state === "invalid")
        throw new Error("Recorded state changed. Reload and try again.");
      setCreateRepos(repos);
      setCreateSelected([]);
      setCreateTicket("");
      setCreateType("feat");
      createTags.reset();
      setCreateBase("");
      setCreateBranch("");
      setCreateOffline(false);
      setCreateRoot(current.worktreesRoot);
      openDialog("create");
      setDialogRevision(revision);
    } catch (e) {
      fail(message(e));
    }
  }
  function openEdit(repo: Repository) {
    setBaseBranch(repo.baseBranch ?? "");
    editTags.reset(repo.tags);
    openDialog("edit", repo.handle);
  }
  /** After a stale refusal: fetch the latest revision and, for edits, the latest saved values. */
  async function reloadDialog() {
    try {
      const latest = await api.snapshot("repositories");
      setSnapshot(latest);
      setDialogRevision(latest.revision);
      if (dialog() === "edit") {
        const repo = latest.repositories.find((r) => r.handle === selected());
        if (!repo) {
          setDialogError({ text: "This repository is no longer registered." });
          return;
        }
        setBaseBranch(repo.baseBranch ?? "");
        editTags.reset(repo.tags);
        setDialogError({ text: "Loaded the latest saved values. Reapply your change and save." });
      } else setDialogError({ text: "Reloaded. Review and confirm again." });
    } catch (e) {
      setDialogError({ text: message(e) });
    }
  }
  /** The Add dialog lists branches of the remote typed so far, once a source is entered. */
  const addBranchTarget = (): BranchTarget => {
    const typed = source().trim();
    const remote = remoteName().trim();
    if (!typed) return { key: "", reason: "Enter the remote URL or clone path first." };
    return {
      key: `source:${typed}\n${remote}`,
      query: { source: typed, ...(remote ? { remote } : {}) },
    };
  };
  /** The edit dialog sends only real changes: never a base that was left alone. */
  const editChanges = () => {
    const repo = repoById(selected());
    const old = repo?.tags ?? [];
    const next = editTags.tags();
    const base = baseBranch().trim();
    const baseChanged = base !== (repo?.baseBranch ?? "");
    return {
      baseChanged,
      base,
      add: next.filter((t) => !old.includes(t)),
      remove: old.filter((t) => !next.includes(t)),
    };
  };
  const editHasChanges = () => {
    const change = editChanges();
    return (
      change.baseChanged ||
      change.add.length > 0 ||
      change.remove.length > 0 ||
      editTags.draft().trim() !== ""
    );
  };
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
    setMenu(false);
    setSelected(handle);
    setDialogError(undefined);
    setFieldErrors({});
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
  async function confirmDialog() {
    const d = dialog();
    const optional = (value: string) => value.trim() || undefined;
    if (d === "create") {
      if (!createTags.commit()) return document.getElementById("create-tags")?.focus();
      const branch = optional(createBranch());
      void submit({
        kind: "create-workspace",
        ticket: createTicket().trim(),
        selection: { handles: createSelected(), tags: createTags.tags() },
        ...(branch ? { branch } : { type: optional(createType()) }),
        base: optional(createBase()),
        offline: createOffline(),
      });
    } else if (d === "add") {
      if (!addTags.commit()) return document.getElementById("add-tags")?.focus();
      void submit({
        kind: "add-repository",
        source: source().trim(),
        id: optional(repoId()),
        remote: optional(remoteName()),
        base: optional(baseBranch()),
        tags: addTags.tags(),
      });
    } else if (d === "edit") {
      if (!editTags.commit()) return document.getElementById("edit-tags")?.focus();
      const change = editChanges();
      if (!change.baseChanged && !change.add.length && !change.remove.length) {
        closeDialog();
        return;
      }
      void submit({
        kind: "set-repository",
        handle: selected(),
        ...(change.baseChanged && change.base ? { base: change.base } : {}),
        clearBase: change.baseChanged && !change.base,
        add: change.add,
        remove: change.remove,
      });
    } else if (d === "clear") void submit({ kind: "clear-instructions" }, settings()?.revision);
    else if (d === "unregister") void submit({ kind: "unregister", handle: selected() });
    else if (d === "stop") {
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
  }
  const confirmLabel = () => CONFIRM[dialog()]?.[busy() && dialog() !== "stop" ? 1 : 0];

  /* ---------- Navigation ---------- */

  let menuToggle: HTMLButtonElement | undefined;
  let menuPanel: HTMLDivElement | undefined;
  let main: HTMLElement | undefined;
  function go(item: Section) {
    setSection(item);
    setMenu(false);
  }
  createEffect(() => {
    if (!menu()) return;
    queueMicrotask(() => menuPanel?.querySelector<HTMLElement>("button, input")?.focus());
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuPanel?.contains(target) && !menuToggle?.contains(target)) setMenu(false);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !dialog()) closeMenu();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", onEscape);
    onCleanup(() => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", onEscape);
    });
  });
  const closeMenu = () => {
    setMenu(false);
    menuToggle?.focus();
  };
  const navButtons = (compact: boolean) => (
    <For each={SECTIONS}>
      {(item) => (
        <button
          type="button"
          class="nav-item"
          aria-current={section() === item.id ? "page" : undefined}
          title={compact && collapsed() ? item.label : undefined}
          onClick={() => go(item.id)}
        >
          <Icon name={item.icon} />
          <span class="label">{item.label}</span>
        </button>
      )}
    </For>
  );
  const stopButton = (compact: boolean) => (
    <button
      type="button"
      class="nav-item"
      title={compact && collapsed() ? "Stop manager" : undefined}
      onClick={() => openDialog("stop")}
    >
      <Icon name="power" />
      <span class="label">Stop manager</span>
    </button>
  );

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
          <aside id="sidebar" aria-label="Sidebar">
            <div class="aside-head">
              <Brand />
              <button
                type="button"
                class="icon-button"
                aria-label={collapsed() ? "Expand sidebar" : "Collapse sidebar"}
                title={collapsed() ? "Expand sidebar" : "Collapse sidebar"}
                aria-expanded={!collapsed()}
                aria-controls="sidebar"
                onClick={() => setCollapsed(!collapsed())}
              >
                <Icon name="sidebar" />
              </button>
            </div>
            <nav aria-label="Main navigation">{navButtons(true)}</nav>
            <div class="aside-actions">
              <AppearancePicker name="appearance" value={appearance()} onChange={setAppearance} />
              {stopButton(true)}
            </div>
          </aside>
          <header class="mobile">
            <button
              ref={menuToggle}
              type="button"
              class="menu-toggle"
              aria-expanded={menu()}
              aria-controls="mobile-menu"
              onClick={() => setMenu(!menu())}
            >
              <Icon name={menu() ? "x" : "menu"} />
              Menu
            </button>
            <Brand />
            <Show when={menu()}>
              <div ref={menuPanel} id="mobile-menu" class="mobile-panel">
                <nav aria-label="Main navigation">{navButtons(false)}</nav>
                <AppearancePicker
                  name="appearance-mobile"
                  value={appearance()}
                  onChange={setAppearance}
                />
                {stopButton(false)}
              </div>
            </Show>
          </header>
          <main ref={main} tabindex="-1">
            <Show when={problem()?.place === "page" && problem()}>
              {(p) => <ProblemNotice problem={p()} onDismiss={() => setProblem(undefined)} />}
            </Show>
            <Show
              when={
                busy() &&
                !dialog() &&
                placeOf(active()!) === "page" &&
                active()?.kind !== "inspect-workspace"
              }
            >
              <div class="progress" role="status">
                <span class="spinner" aria-hidden="true" />
                <span>
                  {operation()?.state === "draining" ? "Cancelling…" : progressLabel(active())}
                </span>
                <Show
                  when={
                    operation()?.id &&
                    (operation()?.state === "running" || operation()?.state === "accepted")
                  }
                >
                  <button type="button" onClick={() => void cancelActive()}>
                    Cancel
                  </button>
                </Show>
              </div>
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
                      addTags.reset();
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
              <SnapshotNotice snapshot={snapshot()} stale={stale()} retry={() => void load()} />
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
                <Show when={snapshot()} fallback={<p>Loading recorded repositories…</p>}>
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
                                <ul class="chips static" aria-label={`Tags for ${r.id}`}>
                                  <For each={r.tags}>{(tag) => <li class="chip">{tag}</li>}</For>
                                </ul>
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
                                data-focus-key={`${r.handle}:actions`}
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
                                  data-focus-key={`${r.handle}:edit`}
                                  disabled={busy() || !writable()}
                                  onClick={() => openEdit(r)}
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  data-focus-key={`${r.handle}:unregister`}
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
                      <Show
                        when={busy() && active()?.kind === "inspect-workspace"}
                        fallback="Check status"
                      >
                        <span class="spinner" aria-hidden="true" />
                        Checking…
                      </Show>
                    </button>
                    <Show when={status()}>
                      {(r) => (
                        <div class="notice" classList={{ ok: r().ready, warn: !r().ready }}>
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
                <SnapshotNotice snapshot={snapshot()} stale={stale()} retry={() => void load()} />
                <div class="list">
                  <Show when={snapshot()} fallback={<p>Loading recorded workspaces…</p>}>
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
              <p class="muted">
                Settings apply to workspaces you create after saving. Existing workspaces keep their
                folders and their AGENTS.md.
              </p>
              <Show when={settingsLoadError()}>
                <div class="notice" role="alert">
                  Settings could not be loaded. {settingsLoadError()}
                  <button type="button" onClick={() => void loadSettings()}>
                    Try again
                  </button>
                </div>
              </Show>
              <Show
                when={settings()}
                fallback={
                  <Show when={!settingsLoadError()}>
                    <p class="muted">Loading settings…</p>
                  </Show>
                }
              >
                {(s) => (
                  <>
                    <section aria-labelledby="root-heading">
                      <h2 id="root-heading">Worktrees root</h2>
                      <p>
                        The folder where Outpost creates new ticket workspaces. Each ticket gets its
                        own folder here, with one worktree per repository inside it.
                      </p>
                      <Show when={exampleRoot()}>
                        {(root) => (
                          <p class="example">
                            For example, creating TCK-1234 for pricing-service makes{" "}
                            <code>
                              {[root(), "TCK-1234", "pricing-service"].join(separator(root()))}
                            </code>
                            .
                          </p>
                        )}
                      </Show>
                      <label for="worktree-root">Folder path</label>
                      <input
                        id="worktree-root"
                        aria-describedby="worktree-root-hint"
                        spellcheck={false}
                        value={path()}
                        onInput={(e) => setPath(e.currentTarget.value)}
                      />
                      <p id="worktree-root-hint" class="hint">
                        Use a full path. Existing workspaces stay where they are.
                      </p>
                      <Show when={problem()?.place === "root" && problem()}>
                        {(p) => (
                          <ProblemNotice problem={p()} onDismiss={() => setProblem(undefined)} />
                        )}
                      </Show>
                      <div class="actions">
                        <button
                          type="button"
                          class="primary"
                          disabled={busy() || !rootChanged() || !path().trim()}
                          onClick={() =>
                            void submit(
                              { kind: "set-future-root", absolutePath: path().trim() },
                              s().revision
                            )
                          }
                        >
                          {busy() && active()?.kind === "set-future-root" ? "Saving…" : "Save root"}
                        </button>
                        <Show when={rootChanged()}>
                          <button
                            type="button"
                            disabled={busy()}
                            onClick={() => setPath(s().worktreesRoot)}
                          >
                            Undo changes
                          </button>
                        </Show>
                      </div>
                    </section>
                    <section aria-labelledby="guidance-heading">
                      <h2 id="guidance-heading">Extra guidance</h2>
                      <p>
                        Notes for coding agents. Outpost adds this text to the AGENTS.md file at the
                        top of each new workspace folder, under an “Additional Instructions”
                        heading.
                      </p>
                      <p class="example">
                        For example: <code>Run npm test in each repository before committing.</code>
                      </p>
                      <label for="instructions">Guidance text</label>
                      <textarea
                        id="instructions"
                        aria-describedby="instructions-hint"
                        placeholder="Run npm test in each repository before committing."
                        value={instructions()}
                        onInput={(e) => setInstructions(e.currentTarget.value)}
                      />
                      <p id="instructions-hint" class="hint">
                        Saved exactly as written. Only workspaces created after you save get it. To
                        stop adding it, choose Remove guidance, or empty the box and save.
                      </p>
                      <Show when={problem()?.place === "guidance" && problem()}>
                        {(p) => (
                          <ProblemNotice problem={p()} onDismiss={() => setProblem(undefined)} />
                        )}
                      </Show>
                      <div class="actions">
                        <button
                          type="button"
                          class="primary"
                          disabled={busy() || !guidanceChanged()}
                          onClick={() =>
                            void submit(
                              instructions()
                                ? { kind: "set-instructions", text: instructions() }
                                : { kind: "clear-instructions" },
                              s().revision
                            )
                          }
                        >
                          {busy() && active()?.kind === "set-instructions"
                            ? "Saving…"
                            : "Save guidance"}
                        </button>
                        <Show when={guidanceChanged()}>
                          <button
                            type="button"
                            disabled={busy()}
                            onClick={() => setInstructions(s().extraInstructions)}
                          >
                            Undo changes
                          </button>
                        </Show>
                        <button
                          type="button"
                          class="danger"
                          disabled={busy() || !s().extraInstructions}
                          onClick={() => openDialog("clear")}
                        >
                          Remove guidance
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
      <div class="toasts" role="status" aria-live="polite">
        <For each={toasts()}>
          {(toast) => <ToastItem toast={toast} onDismiss={() => dismissToast(toast.id)} />}
        </For>
      </div>
      <Show when={dialog()}>
        <dialog
          aria-labelledby="action-title"
          ref={(element) =>
            queueMicrotask(() => {
              if (element.isConnected && !element.open) element.showModal();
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
                  clear: "Remove guidance",
                  stop: "Stop the manager",
                } as Record<string, string>
              )[dialog()]
            }
          </h2>
          <Show when={selected()}>
            <p class="dialog-subject">{repoById(selected())?.id}</p>
          </Show>
          <Show when={dialogError()}>
            {(p) => <ProblemNotice problem={{ ...p(), place: "page" }} />}
          </Show>
          <Show when={dialog() === "add"}>
            <p>
              Records the remote only. Nothing is cloned or fetched until a workspace uses it. A
              clone path is read once for its remote URL and is not changed. A default base is
              checked once on the remote before it is saved.
            </p>
            <label for="source">Remote URL or clone path</label>
            <input
              id="source"
              spellcheck={false}
              aria-invalid={!!fieldErrors().source}
              aria-describedby={fieldErrors().source ? "source-error" : undefined}
              value={source()}
              onInput={(e) => setSource(e.currentTarget.value)}
            />
            <Show when={fieldErrors().source}>
              <p id="source-error" class="field-error" role="alert">
                {fieldErrors().source}
              </p>
            </Show>
            <label for="repo-id">Repository id (optional)</label>
            <input
              id="repo-id"
              spellcheck={false}
              value={repoId()}
              onInput={(e) => setRepoId(e.currentTarget.value)}
            />
            <label for="remote">Remote name (optional)</label>
            <input
              id="remote"
              aria-describedby="remote-hint"
              spellcheck={false}
              value={remoteName()}
              onInput={(e) => setRemoteName(e.currentTarget.value)}
            />
            <p id="remote-hint" class="hint">
              Only needed when a clone path has more than one remote.
            </p>
            <BranchPicker
              id="base"
              label="Default base branch (optional)"
              value={baseBranch()}
              onChange={setBaseBranch}
              target={addBranchTarget()}
              hint="New workspaces start from this branch. Leave it on the remote default to follow the remote HEAD. A single workspace can still use another base."
            />
            <TagInput id="add-tags" label="Tags (optional)" field={addTags} />
          </Show>
          <Show when={dialog() === "create"}>
            <p>
              Worktrees and guidance will be created under {createRoot()}. Creating fetches the
              latest base from each remote unless offline is selected.
            </p>
            <label for="create-ticket">Ticket</label>
            <input
              id="create-ticket"
              spellcheck={false}
              value={createTicket()}
              onInput={(e) => setCreateTicket(e.currentTarget.value)}
            />
            <label for="create-type">Branch type</label>
            <input
              id="create-type"
              spellcheck={false}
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
            <TagInput
              id="create-tags"
              label="Require tags (optional)"
              field={createTags}
              hint="Only repositories with every tag listed here are used. Press Enter or comma to add a tag."
            />
            <details>
              <summary>Base and branch options</summary>
              <label for="create-branch">Exact branch (optional, replaces the branch type)</label>
              <input
                id="create-branch"
                spellcheck={false}
                value={createBranch()}
                onInput={(e) => setCreateBranch(e.currentTarget.value)}
              />
              <label for="create-base">Base branch (optional)</label>
              <input
                id="create-base"
                spellcheck={false}
                value={createBase()}
                onInput={(e) => setCreateBase(e.currentTarget.value)}
              />
              <p>
                Without a base, each repository uses its default base or the remote HEAD. A base
                here applies to this workspace only, for example master for a hotfix.
              </p>
              <label class="check">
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
            <BranchPicker
              id="edit-base"
              label="Default base branch"
              value={baseBranch()}
              onChange={setBaseBranch}
              target={{ key: `repo:${selected()}`, query: { handle: selected() } }}
              saved={repoById(selected())?.baseBranch ?? null}
              hint="Choose “Use remote default” to follow the remote HEAD. A new base is checked on the remote when you save; tag changes never contact it."
            />
            <TagInput id="edit-tags" label="Tags" field={editTags} />
          </Show>
          <Show when={dialog() === "unregister"}>
            <p>
              Unregistering keeps the repository store, its branches and objects. A repository used
              by a workspace cannot be unregistered.
            </p>
          </Show>
          <Show when={dialog() === "clear"}>
            <p>
              Workspaces created from now on will not include this guidance. Existing workspaces
              keep their AGENTS.md as it is.
            </p>
          </Show>
          <Show when={dialog() === "stop"}>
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
          </Show>
          <Show when={busy() && dialog() !== "stop"}>
            <p class="progress inline" role="status">
              <span class="spinner" aria-hidden="true" />
              {operation()?.state === "draining" ? "Cancelling…" : progressLabel(active())}
            </p>
          </Show>
          <div class="dialog-actions">
            <button type="button" onClick={closeDialog}>
              {busy() && dialog() !== "stop" ? "Close" : "Cancel"}
            </button>
            <button
              type="button"
              class="primary"
              classList={{
                danger: dialog() === "unregister" || dialog() === "clear" || dialog() === "stop",
              }}
              aria-busy={busy() && dialog() !== "stop"}
              disabled={busy() || (dialog() === "edit" && !editHasChanges())}
              onClick={() => void confirmDialog()}
            >
              <Show when={busy() && dialog() !== "stop"}>
                <span class="spinner" aria-hidden="true" />
              </Show>
              {confirmLabel()}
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
      <span class="label">Outpost</span>
    </strong>
  );
}
function AppearancePicker(props: {
  name: string;
  value: Appearance;
  onChange: (value: Appearance) => void;
}) {
  const options: ReadonlyArray<{ value: Appearance; label: string; icon: IconName }> = [
    { value: "system", label: "System", icon: "system" },
    { value: "light", label: "Light", icon: "sun" },
    { value: "dark", label: "Dark", icon: "moon" },
  ];
  return (
    <fieldset class="appearance">
      <legend>Appearance</legend>
      <div class="segmented">
        <For each={options}>
          {(option) => (
            <label title={option.label}>
              <input
                type="radio"
                name={props.name}
                value={option.value}
                checked={props.value === option.value}
                onChange={() => props.onChange(option.value)}
              />
              <Icon name={option.icon} />
              <span class="label">{option.label}</span>
            </label>
          )}
        </For>
      </div>
    </fieldset>
  );
}
function ProblemNotice(props: { problem: Problem; onDismiss?: () => void }) {
  return (
    <div class="notice problem" role="alert">
      <Icon name="alert" />
      <p>{props.problem.text}</p>
      <div class="notice-actions">
        <Show when={props.problem.action}>
          {(action) => (
            <button type="button" onClick={() => action().run()}>
              {action().label}
            </button>
          )}
        </Show>
        <Show when={props.onDismiss}>
          {(dismiss) => (
            <button type="button" onClick={() => dismiss()()}>
              Dismiss
            </button>
          )}
        </Show>
      </div>
    </div>
  );
}
/** A short success message. It closes itself after a few seconds unless pointed at or focused. */
function ToastItem(props: { toast: Toast; onDismiss: () => void }) {
  let timer: number | undefined;
  const start = (ms: number) => {
    clearTimeout(timer);
    timer = window.setTimeout(props.onDismiss, ms);
  };
  onMount(() => start(6000));
  onCleanup(() => clearTimeout(timer));
  return (
    <div
      class="toast"
      onPointerEnter={() => clearTimeout(timer)}
      onPointerLeave={() => start(3000)}
      onFocusIn={() => clearTimeout(timer)}
      onFocusOut={() => start(3000)}
    >
      <Icon name="check" />
      <span>{props.toast.text}</span>
      <button type="button" class="icon-button" aria-label="Dismiss" onClick={props.onDismiss}>
        <Icon name="x" size={14} />
      </button>
    </div>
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
function SnapshotNotice(props: {
  snapshot: Snapshot | undefined;
  stale: string;
  retry: () => void;
}) {
  return (
    <>
      <Show when={props.stale}>
        <div class="notice" role="alert">
          Could not update recorded metadata.{" "}
          {props.snapshot && `Last observed ${props.snapshot.observedAt}.`} {props.stale}
          <button type="button" onClick={() => props.retry()}>
            Try again
          </button>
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

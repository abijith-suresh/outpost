import { createSignal } from "solid-js";
import {
  ApiError,
  api,
  errorMessage,
  type Operation,
  type OperationInput,
  type RecordedWorkspace,
  type Snapshot,
  UnknownOperationFailure,
  type WorkspaceStatus,
} from "./api";
import type { Place, Problem } from "./feedback";

const PENDING: ReadonlyArray<Operation["state"]> = [
  "submitting",
  "accepted",
  "running",
  "draining",
];
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type SubmitOptions = { revision?: string; draft?: string };

/**
 * Runs one manager operation at a time: submit, poll until it settles, then report the
 * outcome where the user is looking. Unknown outcomes are never retried automatically;
 * the user checks them deliberately.
 */
export function createOperations(deps: {
  session: () => boolean;
  snapshot: () => Snapshot | undefined;
  dialog: () => string;
  dialogRevision: () => string | undefined;
  detail: () => RecordedWorkspace | undefined;
  failInDialog: (problem: Omit<Problem, "place"> | undefined) => void;
  settingsDraft: (field: "root" | "guidance") => string;
  load: () => Promise<void>;
  loadSettings: (saved?: { field: "root" | "guidance"; draft: string }) => Promise<void>;
  closeDialog: () => void;
  reloadDialog: () => Promise<void>;
  fail: (text: string, place?: Place, action?: Problem["action"]) => void;
  clearProblemFor: (place: Place) => void;
  notify: (text: string) => void;
  repoName: (handle: string) => string | undefined;
  onStatus: (status: WorkspaceStatus, revision: string) => void;
}) {
  const [operation, setOperation] = createSignal<Operation>();
  const [active, setActive] = createSignal<OperationInput>();
  const [busy, setBusy] = createSignal(false);
  const [cancelling, setCancelling] = createSignal(false);
  let activeRevision = "";
  /** The settings field's text when its save was submitted. */
  let submittedDraft = "";

  function progressLabel(input: OperationInput | undefined) {
    const repo = (handle: string) => deps.repoName(handle) ?? "repository";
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

  /** Polls until the action settles. The first check comes almost at once so quick edits finish without a fixed wait. */
  async function settle(op: Operation) {
    let delay = 40;
    while (PENDING.includes(op.state)) {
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
          ? { label: "Reload latest values", run: () => void deps.reloadDialog() }
          : { label: "Reload settings", run: () => void deps.loadSettings() }
        : code === "fetch-failed" && inDialog
          ? { label: "Retry", run: () => void submit(input) }
          : code === "base-missing" && inDialog
            ? {
                label: "Choose another branch",
                run: () => document.getElementById(baseField)?.focus(),
              }
            : undefined;
    if (inDialog && deps.dialog() === inDialog)
      deps.failInDialog({ text, ...(action ? { action } : {}) });
    else deps.fail(text, placeOf(input), action);
  }

  async function finish(input: OperationInput, op: Operation, inDialog: string) {
    setBusy(false);
    // An expired pairing already explains itself; a lost poll must not replace that message.
    if (!deps.session()) return;
    const userCancelled = cancelling();
    setCancelling(false);
    if (op.state === "succeeded") {
      if (input.kind === "inspect-workspace" && op.result?.kind === "workspace-status") {
        if (input.handle === deps.detail()?.handle) deps.onStatus(op.result, activeRevision);
      } else if (placeOf(input) !== "page")
        await deps.loadSettings({
          field: placeOf(input) as "root" | "guidance",
          draft: submittedDraft,
        });
      else await deps.load();
      setOperation(undefined);
      if (inDialog && deps.dialog() === inDialog) deps.closeDialog();
      const result = op.result;
      if (result?.kind === "workspace-created")
        deps.notify(
          `Created ${result.ticket} on ${result.branch} with ${result.memberCount} ${result.memberCount === 1 ? "repository" : "repositories"}.`
        );
      else if (input.kind !== "inspect-workspace") deps.notify(op.message ?? "Done.");
      return;
    }
    if (placeOf(input) === "page") void deps.load();
    if (op.state === "failed") {
      setOperation(undefined);
      if (userCancelled && /cancel/i.test(op.message ?? "")) {
        deps.notify(op.message ?? "Cancelled.");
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
    setOperation(op);
    if (inDialog && deps.dialog() === inDialog) deps.closeDialog();
    deps.fail(
      `${op.message ?? "The outcome is unknown."} Check the outcome before trying again.`,
      "page",
      {
        label: "Check outcome",
        run: () => void checkOutcome(input, op.id),
      }
    );
  }

  async function checkOutcome(input: OperationInput, id: string) {
    deps.clearProblemFor("page");
    try {
      const op = await api.operation(id);
      setOperation(op);
      if (PENDING.includes(op.state)) setBusy(true);
      await finish(input, await settle(op), "");
    } catch (e) {
      deps.fail(errorMessage(e), "page", {
        label: "Check outcome",
        run: () => void checkOutcome(input, id),
      });
    }
  }

  async function submit(input: OperationInput, options: SubmitOptions = {}) {
    const revision = options.revision ?? deps.dialogRevision() ?? deps.snapshot()?.revision;
    if (!revision || busy()) return;
    const inDialog = deps.dialog();
    deps.failInDialog(undefined);
    deps.clearProblemFor(placeOf(input));
    const requestId = crypto.randomUUID();
    setActive(input);
    activeRevision = revision;
    submittedDraft =
      options.draft ?? deps.settingsDraft(placeOf(input) === "root" ? "root" : "guidance");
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
      throw e;
    }
    setOperation(op);
    // Creating can take a while, so it continues on the page. Quick actions finish in the dialog.
    if (input.kind === "create-workspace" && deps.dialog() === inDialog) deps.closeDialog();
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
      deps.fail(errorMessage(e));
    }
  }

  /** Ends the busy state when the pairing ends; an expired session explains itself. */
  const clearBusy = () => setBusy(false);

  return {
    busy,
    operation,
    active,
    cancelling,
    submit,
    cancelActive,
    checkOutcome,
    progressLabel,
    placeOf,
    clearBusy,
  };
}
export type Operations = ReturnType<typeof createOperations>;

import { createMemo, createSignal, For, onCleanup, onMount, Show, untrack } from "solid-js";
import type { ChangedFiles, Data, RemoveBlocker, RemovedMember } from "../../cli/src/protocol.js";
import { ApiError, call, errorMessage } from "./api.js";
import { notify } from "./feedback.js";
import { Icon } from "./icons.js";
import { useManager } from "./inventory.js";
import { Button } from "./ui/button.js";
import { Dialog } from "./ui/dialog.js";
import { Path } from "./ui/path.js";
import { blockerText, keptBranches, list, Prose, plural } from "./workspace-facts.js";

type Plan = Data<"remove">;

function Files(props: { files: ChangedFiles }) {
  const more = () =>
    props.files.modifiedCount -
    props.files.modified.length +
    props.files.untrackedCount -
    props.files.untracked.length;
  return (
    <div class="remove-files">
      <Show when={props.files.modified.length}>
        <span>
          Modified: <span class="mono">{props.files.modified.join(", ")}</span>
        </span>
      </Show>
      <Show when={props.files.untracked.length}>
        <span>
          Untracked: <span class="mono">{props.files.untracked.join(", ")}</span>
        </span>
      </Show>
      <Show when={more() > 0}>
        <span>and {more().toLocaleString()} more</span>
      </Show>
      <Show when={props.files.ignoredCount}>
        <span>{plural(props.files.ignoredCount, "ignored file")}</span>
      </Show>
      <Show when={props.files.submodules}>
        <span>Submodules, which may hold commits that exist only here</span>
      </Show>
    </div>
  );
}

function branchLine(member: RemovedMember) {
  const { outcome, reason, merged, base } = member.branch;
  if (reason === "pending") return "";
  if (outcome === "missing") return "Branch already deleted.";
  if (merged === true) return `Will delete branch (merged into ${base}).`;
  if (merged === false) return `Will keep branch (not merged into ${base}).`;
  return `Will delete branch only if it's merged into ${base}.`;
}

/** The exact tip the user may choose to delete: an unmerged branch that still exists. */
function offeredTip(member: RemovedMember) {
  const { tip, reason, outcome, merged } = member.branch;
  return tip && reason !== "pending" && outcome !== "missing" && merged !== true ? tip : undefined;
}

/** Approvals still offered by this plan. A branch that moved needs approving again. */
function offered(approvals: Record<string, string>, plan: Plan | undefined) {
  return Object.fromEntries(
    Object.entries(approvals).filter(([id, tip]) =>
      plan?.members.some((member) => member.id === id && offeredTip(member) === tip)
    )
  );
}

const needsApproval = (plan: Plan) => plan.blockers.some((b) => b.overridable);

/** How long the confirm button stays off after the plan changes, so one press can't confirm it. */
const SETTLE_MS = 600;

/**
 * Shows what removing a workspace does, from a dry run, and removes it once the user confirms.
 * Approving local changes ("Remove anyway") is bound to the reviewed state: if anything changed
 * since, Outpost refuses and the dialog shows the new plan.
 */
export function RemoveWorkspaceDialog(props: {
  ticket: string;
  branch: string;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const { mutate } = useManager();
  const [plan, setPlan] = createSignal<Plan>();
  const [loadError, setLoadError] = createSignal("");
  const [reviewing, setReviewing] = createSignal(false);
  const [changed, setChanged] = createSignal(false);
  const [stopped, setStopped] = createSignal("");
  const [discard, setDiscard] = createSignal<Record<string, string>>({});
  const [busy, setBusy] = createSignal(false);
  /** Off until a newly shown plan has been on screen briefly and every key and pointer is up. */
  const [settling, setSettling] = createSignal(true);
  const controller = new AbortController();
  onCleanup(() => controller.abort());

  // A press that began before the plan changed must not confirm the new plan.
  let pressed = false;
  let settleTimer: number | undefined;
  let waited = false;
  const release = () => {
    if (waited && !pressed) setSettling(false);
  };
  const down = () => {
    pressed = true;
  };
  const up = () => {
    pressed = false;
    // After this event: the click a key or pointer release starts must still find the button off.
    window.setTimeout(release, 50);
  };
  function settle() {
    setSettling(true);
    waited = false;
    clearTimeout(settleTimer);
    settleTimer = window.setTimeout(() => {
      waited = true;
      release();
    }, SETTLE_MS);
  }
  onCleanup(() => clearTimeout(settleTimer));

  let latest = 0;
  /** The last plan shown, kept when a refresh fails so the next one can say what changed. */
  let shown: Plan | undefined;
  async function review(afterChange = false) {
    const id = ++latest;
    setReviewing(true);
    try {
      const next = await call(
        "remove",
        { ticket: props.ticket, dryRun: true, force: false, offline: false, discard: {} },
        controller.signal
      );
      if (id !== latest) return;
      const previous = shown;
      const different =
        !previous ||
        previous.fingerprint !== next.fingerprint ||
        needsApproval(previous) !== needsApproval(next);
      if (afterChange || (previous && different)) setChanged(true);
      if (afterChange || different) settle();
      setDiscard((old) => offered(old, next));
      shown = next;
      setPlan(next);
      setLoadError("");
    } catch (error) {
      if (id !== latest || controller.signal.aborted) return;
      // A plan that couldn't be checked again can't be confirmed.
      setPlan(undefined);
      setLoadError(errorMessage(error));
    } finally {
      if (id === latest) setReviewing(false);
    }
  }

  // Coming back to the window after fixing something in Git shows the new plan.
  function refresh() {
    if (!untrack(busy)) void review();
  }
  onMount(() => {
    void review();
    window.addEventListener("focus", refresh);
    window.addEventListener("keydown", down, true);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("blur", up);
    onCleanup(() => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("blur", up);
    });
  });

  const blockers = (id: string | null) => plan()?.blockers.filter((b) => b.member === id) ?? [];
  const hard = createMemo(() => plan()?.blockers.filter((b) => !b.overridable) ?? []);
  const approval = createMemo(() => {
    const current = plan();
    return !!current && needsApproval(current);
  });
  /** Branch deletions the user approved that this plan still offers. */
  const approved = createMemo(() => offered(discard(), plan()));
  const worktrees = () => plan()?.members.filter((m) => m.worktree === "would-remove").length ?? 0;

  async function confirm() {
    const current = plan();
    if (!current || reviewing() || settling()) return;
    setStopped("");
    setBusy(true);
    try {
      const result = await mutate(
        "remove",
        {
          ticket: props.ticket,
          dryRun: false,
          force: approval(),
          offline: false,
          discard: approved(),
          expect: current.fingerprint,
        },
        `Removing ${props.ticket}…`
      );
      if (result.status === "removed") {
        const kept = keptBranches(result.members);
        const left = result.leftovers.length
          ? ` The folder still holds ${list(result.leftovers)}.`
          : "";
        notify(`Removed ${props.ticket}.${kept ? ` ${kept}` : ""}${left}`);
        props.onRemoved();
        return;
      }
      // Something changed while removing. Say what stopped it and show the plan as it is now.
      const reason = result.blockers.find((b) => !b.overridable) ?? result.blockers[0];
      if (result.status === "partial" && reason) setStopped(`Removal stopped. ${reason.message}`);
      await review(true);
    } catch (error) {
      if (error instanceof ApiError && error.failure.reason === "workspace-changed") {
        await review(true);
        return;
      }
      throw error;
    } finally {
      setBusy(false);
    }
  }

  function describe(b: RemoveBlocker) {
    switch (b.code) {
      case "agents-modified":
        return "AGENTS.md was edited after Outpost created it.";
      case "dirty":
        return b.message;
      case "missing":
        if (b.overridable)
          return "The folder is missing. If you moved it, move it back: forgetting it can lose staged changes and commits held only in its submodules.";
    }
    return blockerText(b.code, { branch: props.branch, message: b.message });
  }

  function Blocker(blocker: { value: RemoveBlocker }) {
    const b = blocker.value;
    return (
      <Show
        when={b.code === "dirty" && b.files}
        fallback={
          <p class={b.overridable ? "remove-note" : "workspace-blocker"}>
            <Prose text={describe(b)} />
          </p>
        }
      >
        {(files) => <Files files={files()} />}
      </Show>
    );
  }

  return (
    <Dialog
      title="Remove workspace"
      subject={props.ticket}
      confirm={[approval() ? "Remove anyway" : "Remove workspace", "Removing…"]}
      danger
      progress={false}
      submitDisabled={!plan() || reviewing() || settling() || hard().length > 0}
      onClose={props.onClose}
      onConfirm={confirm}
    >
      <Show
        when={plan()}
        fallback={
          <Show
            when={loadError()}
            fallback={
              <p class="remove-loading" role="status">
                <span class="spinner" aria-hidden="true" /> Checking {props.ticket}…
              </p>
            }
          >
            <div class="notice problem" role="alert">
              <Icon name="alert" />
              <p>{loadError()}</p>
              <div class="notice-actions">
                <Button size="sm" busy={reviewing()} onClick={() => void review()}>
                  Review again
                </Button>
              </div>
            </div>
          </Show>
        }
      >
        {(current) => (
          <div class="remove-plan">
            <Show when={changed()}>
              <p class="notice warn" role="status">
                Files changed since you opened this. Review again.
              </p>
            </Show>
            <Show when={stopped()}>
              <p class="notice" role="alert">
                {stopped()}
              </p>
            </Show>
            <p class="remove-summary">
              <Show when={worktrees()} fallback={<>The worktrees are already removed.</>}>
                Removes {plural(worktrees(), "worktree")} from <Path path={current().path} />
              </Show>
            </p>
            <ul class="list remove-members">
              <For each={current().members}>
                {(member) => {
                  const descriptionId = `remove-tip-${member.id}`;
                  return (
                    <li>
                      <div class="remove-member">
                        <strong>{member.id}</strong>
                        <span class="muted">{branchLine(member)}</span>
                      </div>
                      <For each={blockers(member.id)}>{(b) => <Blocker value={b} />}</For>
                      <Show when={offeredTip(member)}>
                        {(full) => (
                          <label class="check remove-discard">
                            <input
                              type="checkbox"
                              aria-label={`Also delete ${member.branch.name} in ${member.id}`}
                              aria-describedby={descriptionId}
                              checked={approved()[member.id] === full()}
                              onChange={(event) => {
                                const checked = event.currentTarget.checked;
                                setDiscard((old) => {
                                  const { [member.id]: _, ...rest } = old;
                                  return checked ? { ...rest, [member.id]: full() } : rest;
                                });
                              }}
                            />
                            <span aria-hidden="true">
                              Also delete <span class="mono">{member.branch.name}</span> (
                              <span class="mono" title={full()}>
                                {full().slice(0, 7)}
                              </span>
                              )
                            </span>
                            <span id={descriptionId} class="visually-hidden">
                              at commit {full()}
                            </span>
                          </label>
                        )}
                      </Show>
                    </li>
                  );
                }}
              </For>
              <For each={blockers(null)}>
                {(b) => (
                  <li>
                    <div class="remove-member">
                      <strong>Workspace folder</strong>
                    </div>
                    <Blocker value={b} />
                  </li>
                )}
              </For>
            </ul>
            <Show
              when={hard().length}
              fallback={
                <Show when={approval()}>
                  <p class="remove-warning">Remove anyway deletes these files and changes.</p>
                </Show>
              }
            >
              <p class="remove-warning">
                Outpost won't remove {props.ticket} until these are fixed.
              </p>
            </Show>
          </div>
        )}
      </Show>
    </Dialog>
  );
}

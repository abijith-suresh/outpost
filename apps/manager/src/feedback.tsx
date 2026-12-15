import { For, onCleanup, onMount, Show } from "solid-js";
import type { Snapshot } from "./api";
import { Icon } from "./icons";

/** Where a problem is shown: next to the setting it concerns, or at the top of the page. */
export type Place = "page" | "root" | "guidance";
export type Problem = { text: string; place: Place; action?: { label: string; run: () => void } };
export type Toast = { id: number; text: string };

export function ProblemNotice(props: { problem: Omit<Problem, "place">; onDismiss?: () => void }) {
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

/** Shows the current problem only when it belongs at `place`. */
export function ProblemAt(props: {
  place: Place;
  problem: Problem | undefined;
  onDismiss?: () => void;
}) {
  return (
    <Show when={props.problem?.place === props.place ? props.problem : undefined}>
      {(problem) => <ProblemNotice problem={problem()} onDismiss={props.onDismiss} />}
    </Show>
  );
}

export function SnapshotNotice(props: {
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

export function Toasts(props: { toasts: Toast[]; onDismiss: (id: number) => void }) {
  return (
    <div class="toasts" role="status" aria-live="polite">
      <For each={props.toasts}>
        {(toast) => <ToastItem toast={toast} onDismiss={() => props.onDismiss(toast.id)} />}
      </For>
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

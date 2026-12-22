import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { Icon } from "./icons.js";
import { useManager } from "./inventory.js";
import { Button, IconButton } from "./ui/button.js";

export type Problem = { text: string; action?: { label: string; run: () => void } };
type Toast = { text: string };

const [toasts, setToasts] = createSignal<Toast[]>([]);
export const [pageProblem, setPageProblem] = createSignal<Problem>();

export function notify(text: string) {
  setToasts((old) => [...old.slice(-2), { text }]);
}

const [announcement, setAnnouncement] = createSignal("");
/** Tells screen reader users about a change that shows only as a small visual cue. */
export function announce(text: string) {
  setAnnouncement("");
  queueMicrotask(() => setAnnouncement(text));
}

export function ProblemNotice(props: { problem?: Problem; onDismiss?: () => void }) {
  return (
    <Show when={props.problem}>
      {(problem) => (
        <div class="notice problem" role="alert">
          <Icon name="alert" />
          <p>{problem().text}</p>
          <div class="notice-actions">
            <Show when={problem().action}>
              {(action) => (
                <Button size="sm" onClick={() => action().run()}>
                  {action().label}
                </Button>
              )}
            </Show>
            <Show when={props.onDismiss}>
              {(dismiss) => (
                <Button size="sm" onClick={() => dismiss()()}>
                  Dismiss
                </Button>
              )}
            </Show>
          </div>
        </div>
      )}
    </Show>
  );
}

/** A failed background read. Polling retries on its own, so there is nothing to click. */
export function ListNotice(props: { what: string; list: { error?: string } }) {
  return (
    <Show when={props.list.error}>
      <p class="notice" role="alert">
        Couldn't load {props.what}. {props.list.error}
      </p>
    </Show>
  );
}

export function Progress() {
  const { pending } = useManager();
  return (
    <Show when={pending()}>
      {(action) => (
        <div class="progress" role="status">
          <span class="spinner" aria-hidden="true" />
          <span>{action().progress}</span>
          <Button size="sm" onClick={() => action().controller.abort()}>
            Cancel
          </Button>
        </div>
      )}
    </Show>
  );
}

const [hosts, setHosts] = createSignal<readonly HTMLElement[]>([]);

/**
 * Shows toasts inside a modal dialog while it is open. Everything outside a modal is inert, so
 * toasts there would sit under the backdrop and ignore clicks.
 */
export function hostToasts(element: HTMLElement) {
  setHosts((old) => [...old, element]);
  onCleanup(() => setHosts((old) => old.filter((host) => host !== element)));
}

export function Toasts() {
  onCleanup(() => {
    setToasts([]);
    setPageProblem(undefined);
  });
  return (
    <Portal mount={hosts().at(-1) ?? document.body}>
      <div class="toasts" role="status" aria-live="polite">
        <span class="visually-hidden">{announcement()}</span>
        <For each={toasts()}>
          {(toast) => (
            <ToastItem
              toast={toast}
              onDismiss={() => setToasts((old) => old.filter((t) => t !== toast))}
            />
          )}
        </For>
      </div>
    </Portal>
  );
}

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
      <span>{props.toast.text}</span>
      <IconButton icon="x" label="Dismiss" size="sm" iconSize={14} onClick={props.onDismiss} />
    </div>
  );
}

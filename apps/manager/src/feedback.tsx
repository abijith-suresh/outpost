import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Icon } from "./icons.js";
import { useManager } from "./inventory.js";

export type Problem = { text: string; action?: { label: string; run: () => void } };
type Toast = { text: string };

const [toasts, setToasts] = createSignal<Toast[]>([]);
export const [pageProblem, setPageProblem] = createSignal<Problem>();

export function notify(text: string) {
  setToasts((old) => [...old.slice(-2), { text }]);
}

export async function copy(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    notify("Copied.");
  } catch {
    setPageProblem({
      text: "Clipboard unavailable. Select the recorded value and copy it manually.",
    });
  }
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
      )}
    </Show>
  );
}

export function ListNotice(props: {
  list: { error?: string; observedAt?: string };
  retry: () => void;
}) {
  const { initialized } = useManager();
  return (
    <Show
      when={props.list.error}
      fallback={
        <Show when={!initialized()}>
          <div class="notice">
            Nothing is recorded in this Outpost home yet. Adding a repository or saving a setting
            creates its metadata.
          </div>
        </Show>
      }
    >
      <div class="notice" role="alert">
        Could not update recorded metadata.{" "}
        {props.list.observedAt && `Last observed ${props.list.observedAt}.`} {props.list.error}
        <button type="button" onClick={props.retry}>
          Try again
        </button>
      </div>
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
          <button type="button" onClick={() => action().controller.abort()}>
            Cancel
          </button>
        </div>
      )}
    </Show>
  );
}

export function Toasts() {
  onCleanup(() => {
    setToasts([]);
    setPageProblem(undefined);
  });
  return (
    <div class="toasts" role="status" aria-live="polite">
      <For each={toasts()}>
        {(toast) => (
          <ToastItem
            toast={toast}
            onDismiss={() => setToasts((old) => old.filter((t) => t !== toast))}
          />
        )}
      </For>
    </div>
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
      <Icon name="check" />
      <span>{props.toast.text}</span>
      <button type="button" class="icon-button" aria-label="Dismiss" onClick={props.onDismiss}>
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

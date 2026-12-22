import {
  createContext,
  createEffect,
  createSignal,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
  useContext,
} from "solid-js";
import { ApiError, errorMessage, session } from "../api.js";
import {
  hostToasts,
  notify,
  type Problem,
  ProblemNotice,
  Progress,
  setPageProblem,
} from "../feedback.js";
import { useManager } from "../inventory.js";
import { Button, type ButtonSize } from "./button.js";

/** Runs an action through the open dialog's submission: busy state, failures and progress. */
const Submission = createContext<{
  run: (action: () => Promise<void>) => Promise<void>;
  submitting: () => boolean;
}>();

/** A second way to finish after a failure, such as adding a repository without checking it. */
export type Recovery = { label: string; run: () => Promise<void> };

/**
 * A modal action dialog. The browser traps focus and closes on Escape; focus returns to the
 * control that opened it. Without `confirm` it only informs, and its one button closes it.
 * While an action runs the dialog stays open, so its busy button keeps showing the progress.
 */
export function Dialog(props: {
  title: string;
  /** The confirm label, then its busy label. */
  confirm?: readonly [string, string];
  danger?: boolean;
  subject?: string;
  submitDisabled?: boolean;
  /** The dialog waits for a background check before it can confirm. */
  waiting?: boolean;
  /** The values the confirm action sends. A change makes the last failure, and its recovery, stale. */
  input?: () => unknown;
  /** Show the running operation's progress line with Cancel. Off when only the button shows it. */
  progress?: boolean;
  onConfirm?: () => Promise<void>;
  /** Offers another action for a failure. Returns nothing to show the failure alone. */
  recover?: (error: ApiError) => Recovery | undefined;
  onClose: () => void;
  children: JSX.Element;
}) {
  const { pending } = useManager();
  const [problem, setProblem] = createSignal<Problem>();
  const [submitting, setSubmitting] = createSignal(false);
  let dialog!: HTMLDialogElement;
  const trigger = document.activeElement;
  createEffect(
    on(
      () => props.input?.(),
      () => setProblem(undefined),
      { defer: true }
    )
  );
  // Escape can't close it mid-action: a second Escape would skip the cancel event.
  createEffect(() => dialog.setAttribute("closedby", submitting() ? "none" : "closerequest"));
  onMount(() => {
    dialog.showModal();
    hostToasts(dialog);
  });
  onCleanup(() => {
    dialog.close();
    queueMicrotask(() => {
      if (trigger instanceof HTMLElement && trigger.isConnected && !trigger.matches(":disabled"))
        trigger.focus();
      else document.querySelector("main")?.focus();
    });
  });

  async function run(action: () => Promise<void>) {
    setProblem(undefined);
    setPageProblem(undefined);
    setSubmitting(true);
    try {
      await action();
    } catch (error) {
      if (!session()) return;
      if (error instanceof DOMException && error.name === "AbortError") {
        notify("Cancelled.");
        return;
      }
      const text = errorMessage(error);
      if (!dialog.open) {
        setPageProblem({ text });
        return;
      }
      const recovery = error instanceof ApiError ? props.recover?.(error) : undefined;
      const reason = error instanceof ApiError && error.failure.reason;
      const next = recovery
        ? { label: recovery.label, run: () => void run(recovery.run) }
        : reason === "fetch-failed" && props.onConfirm
          ? { label: "Retry", run: confirm }
          : reason === "base-missing"
            ? {
                label: "Choose another branch",
                run: () => dialog.querySelector<HTMLInputElement>('[role="combobox"]')?.focus(),
              }
            : undefined;
      setProblem({ text, action: next });
      dialog.scrollTop = 0;
    } finally {
      setSubmitting(false);
    }
  }
  function confirm() {
    if (props.onConfirm) void run(props.onConfirm);
  }
  function close() {
    if (!submitting()) props.onClose();
  }

  return (
    <dialog
      aria-labelledby="action-title"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <h2 id="action-title">{props.title}</h2>
      <Show when={props.subject}>
        <p class="dialog-subject">{props.subject}</p>
      </Show>
      <ProblemNotice problem={problem()} />
      <Submission.Provider value={{ run, submitting }}>{props.children}</Submission.Provider>
      <Show when={submitting() && props.progress !== false}>
        <Progress />
      </Show>
      <div class="dialog-actions">
        <Show
          when={props.confirm}
          fallback={
            <Button
              variant="primary"
              autofocus
              // Also takes focus when a dialog turns informative while open.
              ref={(button) =>
                queueMicrotask(() => dialog.contains(document.activeElement) || button.focus())
              }
              onClick={close}
            >
              Close
            </Button>
          }
        >
          {(labels) => (
            <>
              <Button disabled={submitting()} onClick={close}>
                Cancel
              </Button>
              <Button
                variant={props.danger ? "danger" : "primary"}
                busy={submitting() || props.waiting}
                disabled={!!pending() || submitting() || props.waiting || props.submitDisabled}
                onClick={confirm}
              >
                {labels()[submitting() ? 1 : 0]}
              </Button>
            </>
          )}
        </Show>
      </div>
    </dialog>
  );
}

/** A button inside a dialog whose action runs as the dialog's submission, like its confirm. */
export function DialogButton(props: {
  run: () => Promise<void>;
  size?: ButtonSize;
  children: JSX.Element;
}) {
  const { pending } = useManager();
  const submission = useContext(Submission);
  return (
    <Button
      size={props.size}
      disabled={!!pending() || submission?.submitting()}
      onClick={() => void submission?.run(props.run)}
    >
      {props.children}
    </Button>
  );
}

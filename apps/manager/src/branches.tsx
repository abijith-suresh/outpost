import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { ApiError, api, type BranchListing, type BranchQuery } from "./api";
import { Icon } from "./icons";

/** What the picker lists: a remote it can ask about, or why it cannot ask yet. */
export type BranchTarget = { key: string; query: BranchQuery } | { key: ""; reason: string };

/** At most this many matches render at once; typing narrows the rest. */
const SHOWN = 50;

type Listing = { key: string; data: BranchListing };
type Option = { value: string; label: string; note?: string };

/**
 * A searchable choice of the remote's real branches, plus "use remote default".
 *
 * Branches load only when the list is opened or refreshed, never per keystroke; typing filters
 * the loaded list locally. A result is shown only for the remote it was asked about, so a
 * changed source or a superseded request can never show stale branches. Any typed name is
 * still allowed: Outpost checks it against the remote when the change is saved.
 */
export function BranchPicker(props: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  target: BranchTarget;
  hint: string;
  /** The saved default, marked in the list while editing. */
  saved?: string | null;
}) {
  const [listing, setListing] = createSignal<Listing>();
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<{ text: string; retry: boolean }>();
  const [open, setOpen] = createSignal(false);
  const [active, setActive] = createSignal(0);
  /** True while the text is a search; false after a choice, so reopening shows every branch. */
  const [filtering, setFiltering] = createSignal(false);
  let input: HTMLInputElement | undefined;
  let controller: AbortController | undefined;
  let sequence = 0;

  const current = () => {
    const loaded = listing();
    return loaded && loaded.key === props.target.key ? loaded.data : undefined;
  };
  // A different remote invalidates whatever was loaded or loading for the previous one.
  createEffect(
    on(
      () => props.target.key,
      () => {
        controller?.abort();
        sequence++;
        setLoading(false);
        setError(undefined);
      },
      { defer: true }
    )
  );
  onCleanup(() => controller?.abort());

  async function load(force = false) {
    const target = props.target;
    if (!("query" in target)) {
      setError({ text: target.reason, retry: false });
      return;
    }
    if (!force && (current() || loading())) return;
    controller?.abort();
    const request = new AbortController();
    controller = request;
    const mine = ++sequence;
    setLoading(true);
    setError(undefined);
    try {
      const data = await api.remoteBranches(target.query, request.signal);
      if (mine !== sequence || target.key !== props.target.key) return;
      setListing({ key: target.key, data });
    } catch (e) {
      if (mine !== sequence || request.signal.aborted) return;
      const code = e instanceof ApiError ? e.code : "";
      setError({
        text:
          e instanceof ApiError
            ? e.message
            : "The manager did not answer. Check that it is still running, then retry.",
        retry: code !== "invalid-input",
      });
    } finally {
      if (mine === sequence) setLoading(false);
    }
  }

  /** Loaded branches matching the typed text; every branch after a choice. */
  const matches = createMemo(() => {
    const data = current();
    if (!data) return [];
    const term = filtering() ? props.value.trim().toLocaleLowerCase() : "";
    return term
      ? data.branches.filter((branch) => branch.toLocaleLowerCase().includes(term))
      : data.branches;
  });
  const options = createMemo<Option[]>(() => {
    const data = current();
    const head = data?.head;
    const fallback: Option = {
      value: "",
      label: "Use remote default",
      note: head ? `follows the remote HEAD, now ${head}` : "follows the remote HEAD",
    };
    if (!data) return [fallback];
    const shown = matches()
      .slice(0, SHOWN)
      .map((branch) => {
        const notes = [
          branch === props.saved ? "saved" : "",
          branch === head ? "remote default" : "",
        ].filter(Boolean);
        return {
          value: branch,
          label: branch,
          ...(notes.length ? { note: notes.join(", ") } : {}),
        };
      });
    return [fallback, ...shown];
  });
  const matchCount = () => matches().length;
  /** The highlighted option, kept within the list as it narrows. */
  const highlighted = () => Math.min(active(), options().length - 1);
  const optionId = (index: number) => `${props.id}-option-${index}`;

  function show() {
    if (!open()) {
      const selected = options().findIndex((option) => option.value === props.value.trim());
      setActive(Math.max(0, selected));
      setOpen(true);
    }
    void load();
  }
  function choose(option: Option) {
    props.onChange(option.value);
    setFiltering(false);
    setOpen(false);
    input?.focus();
  }
  function move(delta: number) {
    if (!open()) return show();
    const count = options().length;
    const next = (highlighted() + delta + count) % count;
    setActive(next);
    queueMicrotask(() =>
      document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" })
    );
  }

  const typedUnknown = () => {
    const data = current();
    const value = props.value.trim();
    return !!data && !!value && !data.branches.includes(value);
  };

  return (
    <div class="branch-picker">
      <label for={props.id}>{props.label}</label>
      <div class="branch-input">
        <input
          ref={input}
          id={props.id}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open()}
          aria-controls={`${props.id}-list`}
          aria-activedescendant={open() ? optionId(highlighted()) : undefined}
          aria-describedby={`${props.id}-hint ${props.id}-status`}
          autocomplete="off"
          autocapitalize="off"
          spellcheck={false}
          placeholder="Remote default"
          value={props.value}
          onInput={(event) => {
            props.onChange(event.currentTarget.value);
            setFiltering(true);
            setActive(event.currentTarget.value.trim() ? 1 : 0);
            show();
          }}
          onClick={show}
          onBlur={() => setOpen(false)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              move(1);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              move(-1);
            } else if (event.key === "Enter") {
              // Enter picks the highlighted branch; it never submits the dialog.
              event.preventDefault();
              const option = open() ? options()[highlighted()] : undefined;
              if (option) choose(option);
            } else if (event.key === "Escape" && open()) {
              // Closes the list only, not the dialog around it.
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
            } else if (event.key === "Tab") setOpen(false);
          }}
        />
        <button
          type="button"
          class="branch-toggle"
          tabindex={-1}
          aria-label={open() ? "Hide branches" : "Show branches"}
          aria-controls={`${props.id}-list`}
          aria-expanded={open()}
          // Keeps focus in the text box, so the list stays open until the click lands.
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            if (open()) setOpen(false);
            else {
              setFiltering(false);
              show();
            }
            input?.focus();
          }}
        >
          <Icon name="chevron" size={14} />
        </button>
        <Show when={open()}>
          {/* An overlay, so opening or closing it never moves the controls below. Pointer
            presses keep focus in the text box, which owns the keyboard. */}
          <div class="branch-list" onPointerDown={(event) => event.preventDefault()}>
            <div
              id={`${props.id}-list`}
              role="listbox"
              aria-label="Remote branches"
              class="branch-options"
            >
              <For each={options()}>
                {(option, index) => (
                  <div
                    id={optionId(index())}
                    role="option"
                    tabindex={-1}
                    aria-selected={option.value === props.value.trim()}
                    classList={{ active: index() === highlighted(), fallback: option.value === "" }}
                    onPointerMove={() => setActive(index())}
                    onClick={() => choose(option)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        choose(option);
                      }
                    }}
                  >
                    <span class={option.value ? "mono" : ""}>{option.label}</span>
                    <Show when={option.note}>
                      <span class="branch-note">{option.note}</span>
                    </Show>
                  </div>
                )}
              </For>
            </div>
            {/* Visual only: the status line below announces the same facts. */}
            <div aria-hidden="true">
              <Show when={loading()}>
                <p class="branch-status">
                  <span class="spinner" /> Loading branches…
                </p>
              </Show>
              <Show when={current() && matchCount() === 0}>
                <p class="branch-status">
                  No loaded branch matches. You can still save this name; it is checked on the
                  remote.
                </p>
              </Show>
              <Show when={matchCount() > SHOWN}>
                <p class="branch-status">
                  Showing {SHOWN} of {matchCount()}. Type to narrow the list.
                </p>
              </Show>
            </div>
          </div>
        </Show>
      </div>
      <p id={`${props.id}-hint`} class="hint">
        {props.hint}
      </p>
      <div id={`${props.id}-status`} class="branch-meta" role="status">
        <Show
          when={error()}
          fallback={
            <Show
              when={current()}
              fallback={
                <Show when={loading()}>
                  <span class="spinner" aria-hidden="true" /> Loading branches from the remote…
                </Show>
              }
            >
              {(data) => (
                <span>
                  {data().truncated
                    ? `First ${data().branches.length} branches loaded`
                    : `${data().branches.length} ${data().branches.length === 1 ? "branch" : "branches"} loaded`}
                  {data().head ? `. Remote default: ${data().head}.` : "."}
                  <Show when={typedUnknown()}>
                    {" "}
                    {props.value.trim()} is not in the list; saving checks it on the remote.
                  </Show>
                </span>
              )}
            </Show>
          }
        >
          {(problem) => <span class="field-error">{problem().text}</span>}
        </Show>
        <Show when={"query" in props.target && (!error() || error()?.retry)}>
          <button
            type="button"
            class="link-button"
            disabled={loading()}
            onClick={() => void load(true)}
          >
            {error() ? "Retry" : current() ? "Refresh branches" : "Load branches"}
          </button>
        </Show>
      </div>
    </div>
  );
}

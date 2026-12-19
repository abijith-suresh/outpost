import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import type { Data, Input } from "../../cli/src/protocol.js";
import { ApiError, call, errorMessage } from "./api.js";
import { Icon } from "./icons.js";

const SHOWN = 50;

type Option = { value: string; label: string; note?: string };

export function BranchPicker(props: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  query?: Input<"repo branches">;
  hint: string;
  saved?: string;
}) {
  const [listing, setListing] = createSignal<Data<"repo branches">>();
  const [loading, setLoading] = createSignal<AbortController>();
  const [error, setError] = createSignal<{ text: string; retry: boolean }>();
  const [open, setOpen] = createSignal(false);
  const [active, setActive] = createSignal(0);
  /** True while the text is a search; false after a choice, so reopening shows every branch. */
  const [filtering, setFiltering] = createSignal(false);
  let input: HTMLInputElement | undefined;
  // A listing belongs to the source and remote name that were visible when it was requested.
  createEffect(
    on(
      () => props.query,
      () => {
        setListing(undefined);
        setError(undefined);
        onCleanup(() => {
          loading()?.abort();
          setLoading(undefined);
        });
      }
    )
  );

  async function load() {
    if (!props.query) {
      setError({ text: "Enter the remote URL or clone path first.", retry: false });
      return;
    }
    const request = new AbortController();
    setLoading(request);
    setError(undefined);
    try {
      const data = await call("repo branches", props.query, request.signal);
      if (!request.signal.aborted) setListing(data);
    } catch (e) {
      if (!request.signal.aborted)
        setError({
          text: errorMessage(e),
          retry: !(e instanceof ApiError) || e.failure.retryable,
        });
    } finally {
      if (!request.signal.aborted) setLoading(undefined);
    }
  }

  const matches = createMemo(() => {
    const data = listing();
    if (!data) return [];
    const term = filtering() ? props.value.trim().toLocaleLowerCase() : "";
    return term
      ? data.branches.filter((branch) => branch.toLocaleLowerCase().includes(term))
      : data.branches;
  });
  const options = createMemo<Option[]>(() => {
    const head = listing()?.head;
    const fallback: Option = {
      value: "",
      label: "Use remote default",
      note: head ? `follows the remote HEAD, now ${head}` : "follows the remote HEAD",
    };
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
          note: notes.join(", "),
        };
      });
    return [fallback, ...shown];
  });
  const highlighted = () => Math.min(active(), options().length - 1);
  const optionId = (index: number) => `${props.id}-option-${index}`;

  function show() {
    if (!open()) {
      const selected = options().findIndex((option) => option.value === props.value.trim());
      setActive(Math.max(0, selected));
      setOpen(true);
    }
    if (!listing() && !loading() && !error()) void load();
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
    const data = listing();
    const value = props.value.trim();
    return !!data && !!value && !data.branches.includes(value);
  };

  return (
    <div>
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
              event.preventDefault();
              // Typed text with no match yet must not turn into the remote default.
              const typed = active() !== highlighted();
              const option = open() && !typed ? options()[highlighted()] : undefined;
              if (option) choose(option);
              else setOpen(false);
            } else if (event.key === "Escape" && open()) {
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
          <div class="branch-list" onPointerDown={(event) => event.preventDefault()}>
            <div id={`${props.id}-list`} role="listbox" aria-label="Remote branches">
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
              <Show when={listing() && matches().length === 0}>
                <p class="branch-status">
                  No loaded branch matches. You can still save this name; it is checked on the
                  remote.
                </p>
              </Show>
              <Show when={matches().length > SHOWN}>
                <p class="branch-status">
                  Showing {SHOWN} of {matches().length}. Type to narrow the list.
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
              when={listing()}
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
        <Show when={props.query && (!error() || error()?.retry)}>
          <button type="button" class="link-button" disabled={!!loading()} onClick={load}>
            {error() ? "Retry" : listing() ? "Refresh branches" : "Load branches"}
          </button>
        </Show>
      </div>
    </div>
  );
}

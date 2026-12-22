import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import type { Data, Input } from "../../cli/src/protocol.js";
import { call, errorMessage } from "./api.js";
import { IconButton } from "./ui/button.js";

/**
 * Shows a list in the top layer under its text box, or above it when there is more room there.
 * It covers what follows instead of pushing it down, so nothing moves under the pointer, and no
 * scrolling container clips it.
 */
function float(list: HTMLElement, anchor: HTMLElement | undefined) {
  const box = anchor?.parentElement;
  if (!box) return;
  const target = box;
  function place() {
    const rect = target.getBoundingClientRect();
    const gap = 4;
    const below = innerHeight - rect.bottom - gap * 2;
    const above = rect.top - gap * 2;
    const up = below < 160 && above > below;
    list.style.left = `${rect.left}px`;
    list.style.width = `${rect.width}px`;
    list.style.maxHeight = `min(15rem, ${Math.max(up ? above : below, 96)}px)`;
    list.style.top = up ? "auto" : `${rect.bottom + gap}px`;
    list.style.bottom = up ? `${innerHeight - rect.top + gap}px` : "auto";
  }
  onMount(() => {
    list.showPopover();
    place();
    addEventListener("scroll", place, true);
    addEventListener("resize", place);
  });
  onCleanup(() => {
    removeEventListener("scroll", place, true);
    removeEventListener("resize", place);
  });
}

const SHOWN = 50;

type Option = { value: string; label: string; note?: string };

export function BranchPicker(props: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  query?: Input<"repo branches">;
  error?: boolean;
  /** A small picker inside a row: the label names it for assistive technology only. */
  compact?: boolean;
  /**
   * The branch an empty value uses. It shows as the placeholder and is marked in the list.
   * Defaults to the remote's default branch once the listing arrives.
   */
  placeholder?: string;
  /** Lists "Follow the remote's default" first, so the user can go back to an empty value. */
  follow?: boolean;
  /** Receives each listing, for callers that show the remote's default branch. */
  onLoad?: (listing: Data<"repo branches">) => void;
  /** Receives a failed listing, for callers that act on the reason. */
  onFail?: (error: unknown) => void;
}) {
  const [listing, setListing] = createSignal<Data<"repo branches">>();
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal("");
  const [open, setOpen] = createSignal(false);
  /** Load failures stay quiet until the user looks at the list. */
  const [looked, setLooked] = createSignal(false);
  const [active, setActive] = createSignal(0);
  /** True while the text is a search; false after a choice, so reopening shows every branch. */
  const [filtering, setFiltering] = createSignal(false);
  let input: HTMLInputElement | undefined;
  let request: AbortController | undefined;
  onCleanup(() => request?.abort());

  async function load() {
    const query = props.query;
    request?.abort();
    if (!query) return;
    const controller = new AbortController();
    request = controller;
    setLoading(true);
    setError("");
    try {
      const data = await call("repo branches", query, controller.signal);
      if (!controller.signal.aborted) {
        setListing(data);
        props.onLoad?.(data);
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(errorMessage(e));
        props.onFail?.(e);
      }
    } finally {
      if (request === controller) {
        request = undefined;
        setLoading(false);
      }
    }
  }

  // Branches load in the background whenever the source is known. A typed source settles first.
  createEffect(
    on(
      () => props.query,
      (query) => {
        request?.abort();
        setListing(undefined);
        setError("");
        setLooked(false);
        setLoading(false);
        if (!query) return;
        const timer = window.setTimeout(load, "source" in query ? 400 : 0);
        onCleanup(() => clearTimeout(timer));
      }
    )
  );

  const matches = createMemo(() => {
    const data = listing();
    if (!data) return [];
    const term = filtering() ? props.value.trim().toLocaleLowerCase() : "";
    return term
      ? data.branches.filter((branch) => branch.toLocaleLowerCase().includes(term))
      : data.branches;
  });
  /** The branch an empty value uses: the caller's, else the remote's default once known. */
  const usual = () => props.placeholder ?? listing()?.head ?? undefined;
  const options = createMemo<Option[]>(() => {
    const head = listing()?.head;
    const shown = matches()
      .slice(0, SHOWN)
      .map((branch) => ({
        value: branch,
        label: branch,
        note: branch === usual() ? "default" : undefined,
      }));
    if (!props.follow) return shown;
    const follow = head ? `Follow the remote's default (${head})` : "Follow the remote's default";
    return [{ value: "", label: follow }, ...shown];
  });
  /** The option Enter picks, or -1 when the user hasn't highlighted one. */
  const highlighted = () => Math.min(active(), options().length - 1);
  /** The option in effect. With a follow option, an empty value selects it. */
  const current = () => props.value.trim() || (props.follow ? "" : (usual() ?? ""));
  const optionId = (index: number) => `${props.id}-option-${index}`;

  function show() {
    setLooked(true);
    if (open()) return;
    setActive(options().findIndex((option) => option.value === current()));
    setOpen(true);
    // A failed listing is retried only when the list transitions from closed to open.
    if (error() && !loading()) void load();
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
    if (!count) return;
    const from = highlighted();
    const next = from < 0 ? (delta > 0 ? 0 : count - 1) : (from + delta + count) % count;
    setActive(next);
    queueMicrotask(() =>
      document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" })
    );
  }

  const typedUnknown = () => {
    const data = listing();
    const value = props.value.trim();
    return !!data && !data.truncated && !!value && !data.branches.includes(value);
  };
  const openStatus = () => {
    if (!open()) return "";
    if (!props.query) return "Enter the remote URL or clone path first.";
    if (loading() && !listing()) return "Loading branches…";
    if (listing() && matches().length === 0) return "No matching branch.";
    if (matches().length > SHOWN)
      return `Showing ${SHOWN} of ${matches().length}. Type to narrow the list.`;
    return "";
  };

  return (
    <div class={props.compact ? "branch-picker compact" : "branch-picker"}>
      <Show when={!props.compact}>
        <label for={props.id}>{props.label}</label>
      </Show>
      <div class="branch-input">
        <input
          ref={input}
          id={props.id}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open()}
          aria-controls={`${props.id}-list`}
          aria-label={props.compact ? props.label : undefined}
          aria-activedescendant={open() && highlighted() >= 0 ? optionId(highlighted()) : undefined}
          aria-invalid={props.error}
          aria-describedby={`${props.id}-status`}
          autocomplete="off"
          autocapitalize="off"
          spellcheck={false}
          placeholder={usual()}
          value={props.value}
          onInput={(event) => {
            props.onChange(event.currentTarget.value);
            setFiltering(true);
            show();
            // Typed text is the value; Enter picks an option only after the user highlights one.
            setActive(-1);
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
              const option = open() ? options()[highlighted()] : undefined;
              if (option) choose(option);
              else setOpen(false);
            } else if (event.key === "Escape" && open()) {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
            } else if (event.key === "Tab") setOpen(false);
          }}
        />
        <IconButton
          icon="chevron"
          iconSize={14}
          class="branch-toggle"
          tabindex={-1}
          label={open() ? "Hide branches" : "Show branches"}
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
        />
        <Show when={open()}>
          <div
            class="branch-list"
            popover="manual"
            ref={(list) => float(list, input)}
            onPointerDown={(event) => event.preventDefault()}
          >
            <div id={`${props.id}-list`} role="listbox" aria-label="Remote branches">
              <For each={options()}>
                {(option, index) => (
                  <div
                    id={optionId(index())}
                    role="option"
                    tabindex={-1}
                    aria-selected={option.value === current()}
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
              <Show when={!props.query}>
                <p class="branch-status">Enter the remote URL or clone path first.</p>
              </Show>
              <Show when={loading() && !listing()}>
                <p class="branch-status">
                  <span class="spinner" /> Loading branches…
                </p>
              </Show>
              <Show when={listing() && matches().length === 0}>
                <p class="branch-status">No matching branch.</p>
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
      <div id={`${props.id}-status`} class="branch-meta" role="status">
        <Show
          when={looked() && error()}
          fallback={
            <Show when={typedUnknown()}>
              <span class="branch-unknown">{props.value.trim()} isn't on the remote.</span>
            </Show>
          }
        >
          <span class="field-error">{error()}</span>
        </Show>
        <Show when={openStatus()}>
          {(status) => <span class="visually-hidden">{status()}</span>}
        </Show>
      </div>
    </div>
  );
}

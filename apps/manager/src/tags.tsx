import { createSignal, For, Show } from "solid-js";
import { Icon } from "./icons";

/** Mirrors the CLI tag rule so mistakes show before anything is sent. */
const TAG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_TAGS = 128;

export type TagField = ReturnType<typeof createTagField>;

/** Chosen tags plus the text still being typed. Nothing here talks to the manager. */
export function createTagField() {
  const [tags, setTags] = createSignal<string[]>([]);
  const [draft, setDraft] = createSignal("");
  const [error, setError] = createSignal("");
  /** Adds every complete tag in `text`. Returns false and keeps the rest when one is invalid. */
  const add = (text: string) => {
    const words = text
      .split(/[\s,]+/)
      .map((word) => word.trim().toLowerCase())
      .filter(Boolean);
    const invalid = words.filter((word) => !TAG.test(word));
    const next = [...tags()];
    for (const word of words) if (TAG.test(word) && !next.includes(word)) next.push(word);
    if (next.length > MAX_TAGS) {
      setError(`A repository can have at most ${MAX_TAGS} tags.`);
      return false;
    }
    setTags(next);
    setDraft(invalid.join(", "));
    setError(
      invalid.length
        ? `${invalid.map((word) => `"${word}"`).join(", ")} can't be used. Tags use lowercase letters, numbers, dots, underscores or hyphens, start with a letter or number and have at most 64 characters.`
        : ""
    );
    return invalid.length === 0;
  };
  return {
    tags,
    draft,
    setDraft,
    error,
    add,
    remove: (tag: string) => setTags(tags().filter((item) => item !== tag)),
    /** Adds the pending text so Save never drops a tag the user typed but did not confirm. */
    commit: () => add(draft()),
    reset: (initial: readonly string[] = []) => {
      setTags([...initial]);
      setDraft("");
      setError("");
    },
  };
}

export function TagInput(props: { id: string; label: string; field: TagField; hint?: string }) {
  let input: HTMLInputElement | undefined;
  let list: HTMLUListElement | undefined;
  const chipButtons = () => [...(list?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
  const removeAt = (index: number) => {
    const tag = props.field.tags()[index];
    if (tag === undefined) return;
    props.field.remove(tag);
    // Keep focus on the nearest remaining tag, or return it to the text box.
    queueMicrotask(() => {
      const buttons = chipButtons();
      (buttons[Math.min(index, buttons.length - 1)] ?? input)?.focus();
    });
  };
  return (
    <div class="tag-field">
      <label for={props.id}>{props.label}</label>
      <div class="tag-box" classList={{ invalid: !!props.field.error() }}>
        <Show when={props.field.tags().length > 0}>
          <ul ref={list} class="chips">
            <For each={props.field.tags()}>
              {(tag, index) => (
                <li class="chip">
                  <span>{tag}</span>
                  <button
                    type="button"
                    aria-label={`Remove tag ${tag}`}
                    title={`Remove ${tag}`}
                    onClick={() => removeAt(index())}
                    onKeyDown={(event) => {
                      if (event.key === "Backspace" || event.key === "Delete") {
                        event.preventDefault();
                        removeAt(index());
                      } else if (event.key === "ArrowLeft") {
                        event.preventDefault();
                        chipButtons()[index() - 1]?.focus();
                      } else if (event.key === "ArrowRight") {
                        event.preventDefault();
                        (chipButtons()[index() + 1] ?? input)?.focus();
                      }
                    }}
                  >
                    <Icon name="x" size={12} />
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <input
          ref={input}
          id={props.id}
          autocomplete="off"
          autocapitalize="off"
          spellcheck={false}
          enterkeyhint="done"
          aria-invalid={!!props.field.error()}
          aria-describedby={`${props.id}-hint${props.field.error() ? ` ${props.id}-error` : ""}`}
          value={props.field.draft()}
          onInput={(event) => {
            const value = event.currentTarget.value;
            if (/[,\n]/.test(value)) props.field.add(value);
            else props.field.setDraft(value);
          }}
          onPaste={(event) => {
            const text = event.clipboardData?.getData("text") ?? "";
            if (!/[\s,]/.test(text.trim())) return;
            event.preventDefault();
            props.field.add(`${props.field.draft()} ${text}`);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              // Enter adds the tag; it never submits the surrounding dialog.
              event.preventDefault();
              props.field.commit();
            } else if (
              event.key === "Backspace" &&
              !props.field.draft() &&
              props.field.tags().length
            ) {
              event.preventDefault();
              chipButtons().at(-1)?.focus();
            } else if (event.key === "ArrowLeft" && event.currentTarget.selectionStart === 0) {
              chipButtons().at(-1)?.focus();
            }
          }}
        />
      </div>
      <p id={`${props.id}-hint`} class="hint">
        {props.hint ??
          "Press Enter or comma to add a tag. Paste several at once. Backspace selects the last tag to remove."}
      </p>
      <Show when={props.field.error()}>
        <p id={`${props.id}-error`} class="field-error" role="alert">
          {props.field.error()}
        </p>
      </Show>
    </div>
  );
}

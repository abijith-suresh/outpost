import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { IconButton } from "./button.js";

export type MenuItem =
  { label: string; onSelect: () => void; disabled?: boolean; danger?: boolean } | "separator";

/** A ⋯ button with a keyboard-navigable action menu. */
export function Menu(props: { label: string; items: readonly MenuItem[]; disabled?: boolean }) {
  const [open, setOpen] = createSignal(false);
  let trigger!: HTMLButtonElement;
  let last = false;

  function close() {
    setOpen(false);
    trigger.focus();
  }

  function Popup() {
    let menu!: HTMLDivElement;
    const items = () => [...menu.querySelectorAll<HTMLButtonElement>("button:enabled")];
    function outside(event: Event) {
      if (!event.composedPath().includes(menu) && !event.composedPath().includes(trigger))
        setOpen(false);
    }
    onMount(() => {
      if (menu.getBoundingClientRect().bottom > window.innerHeight) menu.classList.add("above");
      items()
        .at(last ? -1 : 0)
        ?.focus();
      document.addEventListener("pointerdown", outside);
      document.addEventListener("focusin", outside);
    });
    onCleanup(() => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    });

    function navigate(event: KeyboardEvent) {
      const buttons = items();
      const index = buttons.indexOf(event.target as HTMLButtonElement);
      switch (event.key) {
        case "Escape":
          close();
          break;
        case "Tab":
          close();
          return;
        case "Home":
          buttons.at(0)?.focus();
          break;
        case "End":
          buttons.at(-1)?.focus();
          break;
        case "ArrowDown":
          buttons[(index + 1) % buttons.length]?.focus();
          break;
        case "ArrowUp":
          buttons.at(index - 1)?.focus();
          break;
        default:
          return;
      }
      event.preventDefault();
    }

    return (
      <div ref={menu} class="menu" role="menu" aria-label={props.label} onKeyDown={navigate}>
        <For each={props.items}>
          {(item) =>
            item === "separator" ? (
              <hr />
            ) : (
              <button
                type="button"
                role="menuitem"
                tabindex={-1}
                data-tone={item.danger ? "danger" : undefined}
                disabled={item.disabled}
                onClick={() => {
                  close();
                  item.onSelect();
                }}
              >
                {item.label}
              </button>
            )
          }
        </For>
      </div>
    );
  }

  return (
    <div class="menu-anchor">
      <IconButton
        ref={trigger}
        icon="more"
        label={props.label}
        size="sm"
        aria-haspopup="menu"
        aria-expanded={open()}
        disabled={props.disabled}
        onClick={() => {
          last = false;
          setOpen(!open());
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            last = event.key === "ArrowUp";
            setOpen(true);
          }
        }}
      />
      <Show when={open()}>
        <Popup />
      </Show>
    </div>
  );
}

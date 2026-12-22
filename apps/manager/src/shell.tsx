import { For, Show } from "solid-js";
import { session } from "./api.js";
import { Icon, type IconName } from "./icons.js";
import type { Section } from "./inventory.js";

const SECTIONS: ReadonlyArray<{ id: Section; label: string; icon: IconName }> = [
  { id: "workspaces", label: "Workspaces", icon: "workspaces" },
  { id: "repositories", label: "Repositories", icon: "repositories" },
  { id: "settings", label: "Settings", icon: "settings" },
];

export function Brand() {
  return (
    <strong class="brand">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 22V3" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
        <path class="flag" d="M6 3.5h12l-3 4 3 4H6z" />
      </svg>
      Outpost
    </strong>
  );
}

export function Navigation(props: { section: Section; onGo: (section: Section) => void }) {
  function Links() {
    return (
      <nav aria-label="Main navigation">
        <For each={SECTIONS}>
          {(item) => (
            <button
              type="button"
              class="nav-item"
              aria-current={props.section === item.id ? "page" : undefined}
              onClick={() => props.onGo(item.id)}
            >
              <Icon name={item.icon} />
              {item.label}
            </button>
          )}
        </For>
      </nav>
    );
  }

  return (
    <>
      <aside aria-label="Sidebar">
        <Brand />
        <Links />
        <Show when={session()}>
          {(current) => <footer class="version">Outpost {current().version}</footer>}
        </Show>
      </aside>
      <header class="mobile">
        <Brand />
        <Links />
      </header>
    </>
  );
}

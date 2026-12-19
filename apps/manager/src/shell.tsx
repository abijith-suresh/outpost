import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { Icon, type IconName } from "./icons.js";
import type { Section } from "./inventory.js";

type Appearance = "system" | "light" | "dark";

const [appearance, setAppearance] = createSignal<Appearance>("system");

const SECTIONS: ReadonlyArray<{ id: Section; label: string; icon: IconName }> = [
  { id: "repositories", label: "Repositories", icon: "repositories" },
  { id: "workspaces", label: "Workspaces", icon: "workspaces" },
  { id: "settings", label: "Settings", icon: "settings" },
];

export function Brand() {
  return (
    <strong class="brand">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 22V3" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
        <path class="flag" d="M6 3.5h12l-3 4 3 4H6z" />
      </svg>
      <span class="label">Outpost</span>
    </strong>
  );
}

function AppearancePicker(props: { name: string }) {
  const options: ReadonlyArray<{ value: Appearance; label: string; icon: IconName }> = [
    { value: "system", label: "System", icon: "system" },
    { value: "light", label: "Light", icon: "sun" },
    { value: "dark", label: "Dark", icon: "moon" },
  ];
  return (
    <fieldset class="appearance">
      <legend>Appearance</legend>
      <div class="segmented">
        <For each={options}>
          {(option) => (
            <label title={option.label}>
              <input
                type="radio"
                name={props.name}
                value={option.value}
                checked={appearance() === option.value}
                onChange={() => setAppearance(option.value)}
              />
              <Icon name={option.icon} />
              <span class="label">{option.label}</span>
            </label>
          )}
        </For>
      </div>
    </fieldset>
  );
}

export function Navigation(props: {
  section: Section;
  onGo: (section: Section) => void;
  onStop: () => void;
}) {
  const [collapsed, setCollapsed] = createSignal(false);
  const [menu, setMenu] = createSignal(false);
  let menuToggle: HTMLButtonElement | undefined;
  let menuPanel: HTMLDivElement | undefined;
  function closeMenu() {
    setMenu(false);
    menuToggle?.focus();
  }

  createEffect(() => {
    const choice = appearance();
    if (choice === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = choice;
  });
  createEffect(() => {
    if (!menu()) return;
    queueMicrotask(() => menuPanel?.querySelector<HTMLElement>("button")?.focus());
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuPanel?.contains(target) && !menuToggle?.contains(target)) setMenu(false);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenu();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", onEscape);
    onCleanup(() => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", onEscape);
    });
  });

  function Links(view: { mobile?: boolean }) {
    const compact = () => !view.mobile && collapsed();
    return (
      <>
        <nav aria-label="Main navigation">
          <For each={SECTIONS}>
            {(item) => (
              <button
                type="button"
                class="nav-item"
                aria-current={props.section === item.id ? "page" : undefined}
                title={compact() ? item.label : undefined}
                onClick={() => {
                  if (view.mobile) closeMenu();
                  props.onGo(item.id);
                }}
              >
                <Icon name={item.icon} />
                <span class="label">{item.label}</span>
              </button>
            )}
          </For>
        </nav>
        <div class="aside-actions">
          <AppearancePicker name={view.mobile ? "appearance-mobile" : "appearance"} />
          <button
            type="button"
            class="nav-item"
            title={compact() ? "Stop manager" : undefined}
            onClick={() => {
              if (view.mobile) closeMenu();
              props.onStop();
            }}
          >
            <Icon name="power" />
            <span class="label">Stop manager</span>
          </button>
        </div>
      </>
    );
  }

  const toggleLabel = () => (collapsed() ? "Expand sidebar" : "Collapse sidebar");
  return (
    <>
      <aside id="sidebar" aria-label="Sidebar" classList={{ collapsed: collapsed() }}>
        <div class="aside-head">
          <Brand />
          <button
            type="button"
            class="icon-button"
            aria-label={toggleLabel()}
            title={toggleLabel()}
            aria-expanded={!collapsed()}
            aria-controls="sidebar"
            onClick={() => setCollapsed(!collapsed())}
          >
            <Icon name="sidebar" />
          </button>
        </div>
        <Links />
      </aside>
      <header class="mobile">
        <button
          ref={menuToggle}
          type="button"
          class="menu-toggle"
          aria-expanded={menu()}
          aria-controls="mobile-menu"
          onClick={() => setMenu(!menu())}
        >
          <Icon name={menu() ? "x" : "menu"} />
          Menu
        </button>
        <Brand />
        <Show when={menu()}>
          <div ref={menuPanel} id="mobile-menu" class="mobile-panel">
            <Links mobile />
          </div>
        </Show>
      </header>
    </>
  );
}

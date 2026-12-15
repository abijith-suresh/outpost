import { createEffect, For, onCleanup, Show } from "solid-js";
import { Icon, type IconName } from "./icons";
import type { Section } from "./inventory";

export type Appearance = "system" | "light" | "dark";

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

function AppearancePicker(props: {
  name: string;
  value: Appearance;
  onChange: (value: Appearance) => void;
}) {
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
                checked={props.value === option.value}
                onChange={() => props.onChange(option.value)}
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

function NavButtons(props: {
  section: Section;
  compact: boolean;
  collapsed: boolean;
  onGo: (section: Section) => void;
}) {
  return (
    <For each={SECTIONS}>
      {(item) => (
        <button
          type="button"
          class="nav-item"
          aria-current={props.section === item.id ? "page" : undefined}
          title={props.compact && props.collapsed ? item.label : undefined}
          onClick={() => props.onGo(item.id)}
        >
          <Icon name={item.icon} />
          <span class="label">{item.label}</span>
        </button>
      )}
    </For>
  );
}

function StopButton(props: { compact: boolean; collapsed: boolean; onStop: () => void }) {
  return (
    <button
      type="button"
      class="nav-item"
      title={props.compact && props.collapsed ? "Stop manager" : undefined}
      onClick={props.onStop}
    >
      <Icon name="power" />
      <span class="label">Stop manager</span>
    </button>
  );
}

type ShellProps = {
  section: Section;
  collapsed: boolean;
  appearance: Appearance;
  onGo: (section: Section) => void;
  onAppearance: (value: Appearance) => void;
  onStop: () => void;
};

export function Sidebar(props: ShellProps & { onToggleCollapsed: () => void }) {
  return (
    <aside id="sidebar" aria-label="Sidebar">
      <div class="aside-head">
        <Brand />
        <button
          type="button"
          class="icon-button"
          aria-label={props.collapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={props.collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!props.collapsed}
          aria-controls="sidebar"
          onClick={props.onToggleCollapsed}
        >
          <Icon name="sidebar" />
        </button>
      </div>
      <nav aria-label="Main navigation">
        <NavButtons section={props.section} compact collapsed={props.collapsed} onGo={props.onGo} />
      </nav>
      <div class="aside-actions">
        <AppearancePicker
          name="appearance"
          value={props.appearance}
          onChange={props.onAppearance}
        />
        <StopButton compact collapsed={props.collapsed} onStop={props.onStop} />
      </div>
    </aside>
  );
}

export function MobileHeader(
  props: ShellProps & {
    menu: boolean;
    dialogOpen: boolean;
    onMenuChange: (open: boolean) => void;
  }
) {
  let menuToggle: HTMLButtonElement | undefined;
  let menuPanel: HTMLDivElement | undefined;
  const closeMenu = () => {
    props.onMenuChange(false);
    menuToggle?.focus();
  };
  createEffect(() => {
    if (!props.menu) return;
    queueMicrotask(() => menuPanel?.querySelector<HTMLElement>("button, input")?.focus());
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuPanel?.contains(target) && !menuToggle?.contains(target)) props.onMenuChange(false);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !props.dialogOpen) closeMenu();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", onEscape);
    onCleanup(() => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", onEscape);
    });
  });
  return (
    <header class="mobile">
      <button
        ref={menuToggle}
        type="button"
        class="menu-toggle"
        aria-expanded={props.menu}
        aria-controls="mobile-menu"
        onClick={() => props.onMenuChange(!props.menu)}
      >
        <Icon name={props.menu ? "x" : "menu"} />
        Menu
      </button>
      <Brand />
      <Show when={props.menu}>
        <div ref={menuPanel} id="mobile-menu" class="mobile-panel">
          <nav aria-label="Main navigation">
            <NavButtons
              section={props.section}
              compact={false}
              collapsed={props.collapsed}
              onGo={props.onGo}
            />
          </nav>
          <AppearancePicker
            name="appearance-mobile"
            value={props.appearance}
            onChange={props.onAppearance}
          />
          <StopButton compact={false} collapsed={props.collapsed} onStop={props.onStop} />
        </div>
      </Show>
    </header>
  );
}

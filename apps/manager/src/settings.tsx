import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import type { Data } from "../../cli/src/protocol.js";
import { call, errorMessage, session } from "./api.js";
import { notify, setPageProblem } from "./feedback.js";
import { Icon } from "./icons.js";
import { useManager } from "./inventory.js";
import { Button } from "./ui/button.js";
import { type FieldAria, SettingRow } from "./ui/field.js";
import { PageHeader } from "./ui/page.js";

const appearances = [
  { value: "system", label: "System", icon: "system" },
  { value: "light", label: "Light", icon: "sun" },
  { value: "dark", label: "Dark", icon: "moon" },
] as const;

function AppearancePicker(props: { aria: FieldAria }) {
  // The blocking theme script has already applied the saved preference.
  const dataset = document.documentElement.dataset;
  async function choose(value: (typeof appearances)[number]["value"]) {
    if (value === "system") delete dataset.theme;
    else dataset.theme = value;
    try {
      await cookieStore.set({
        name: "outpost-appearance",
        value,
        path: "/",
        sameSite: "strict",
        expires: Date.now() + 31_536_000 * 1000,
      });
    } catch {
      setPageProblem({ text: "Couldn't save the appearance. Allow cookies for this page." });
    }
  }

  return (
    <fieldset
      class="appearance"
      aria-labelledby={props.aria["aria-labelledby"]}
      aria-describedby={props.aria["aria-describedby"]}
    >
      <div class="segmented">
        <For each={appearances}>
          {(option) => (
            <label>
              <input
                type="radio"
                name="appearance"
                value={option.value}
                checked={(dataset.theme ?? "system") === option.value}
                onChange={() => choose(option.value)}
              />
              <Icon name={option.icon} />
              {option.label}
            </label>
          )}
        </For>
      </div>
    </fieldset>
  );
}

export function SettingsView(props: { active: boolean }) {
  const { mutate, pending } = useManager();
  const [settings, setSettings] = createSignal<Data<"config list">>();
  const [loadError, setLoadError] = createSignal("");
  const [path, setPath] = createSignal("");
  const [instructions, setInstructions] = createSignal("");
  const [rootError, setRootError] = createSignal("");
  const [guidanceError, setGuidanceError] = createSignal("");
  let request: AbortController | undefined;

  async function load() {
    request?.abort();
    const controller = new AbortController();
    request = controller;
    try {
      const saved = await call("config list", {}, controller.signal);
      if (controller.signal.aborted) return;
      const previous = settings();
      if (!previous || path() === previous.worktreesRoot) setPath(saved.worktreesRoot);
      if (!previous || instructions() === previous.guidance) setInstructions(saved.guidance);
      setSettings(saved);
      setLoadError("");
    } catch (error) {
      if (!controller.signal.aborted) setLoadError(errorMessage(error));
    }
  }
  createEffect(() => {
    if (!props.active) return;
    void load();
    const reload = () => {
      if (loadError()) void load();
    };
    window.addEventListener("focus", reload);
    onCleanup(() => {
      request?.abort();
      window.removeEventListener("focus", reload);
    });
  });

  const rootChanged = () => path().trim() !== settings()?.worktreesRoot;
  const guidanceChanged = () => instructions() !== settings()?.guidance;
  const invalidPath = () => !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path().trim());
  const pathError = () => (invalidPath() ? "Enter a full path." : rootError());

  function discard() {
    const saved = settings();
    if (!saved) return;
    setPath(saved.worktreesRoot);
    setInstructions(saved.guidance);
    setRootError("");
    setGuidanceError("");
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (pending() || invalidPath()) return;
    const changeRoot = rootChanged();
    const changeGuidance = guidanceChanged();
    if (!changeRoot && !changeGuidance) return;
    setRootError("");
    setGuidanceError("");

    // Save one field at a time, keeping each saved field as the new baseline.
    if (changeRoot) {
      try {
        const result = await mutate(
          "config set",
          { worktreesRoot: path().trim() },
          "Saving worktrees folder…"
        );
        request?.abort();
        setSettings((old) => old && { ...old, ...result });
        setPath(result.worktreesRoot);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError")
          return notify("Cancelled.");
        if (!session()) return;
        setRootError(errorMessage(error));
      }
    }
    if (changeGuidance) {
      const text = instructions();
      try {
        await mutate("guidance set", { text }, "Saving guidance…");
        request?.abort();
        setSettings((old) => old && { ...old, guidance: text });
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return notify(
            changeRoot && !rootError()
              ? "Worktrees folder saved. Guidance cancelled."
              : "Cancelled."
          );
        }
        setGuidanceError(errorMessage(error));
      }
    }
    if (!rootError() && !guidanceError()) notify("Settings saved.");
    else if (changeRoot && !rootError()) notify("Worktrees folder saved.");
    else if (changeGuidance && !guidanceError()) notify("Guidance saved.");
  }

  return (
    <Show when={props.active}>
      <PageHeader title="Settings" />
      <Show when={loadError()}>
        <p class="notice" role="alert">
          Couldn't load settings. {loadError()}
        </p>
      </Show>
      <Show when={!settings() && !loadError()}>
        <p class="muted">Loading settings…</p>
      </Show>
      <form class="settings" onSubmit={save}>
        <Show when={settings()}>
          <SettingRow
            id="worktree-root"
            label="Worktrees folder"
            purpose="Where new workspaces are created."
            error={pathError()}
          >
            {(aria) => (
              <input
                {...aria}
                spellcheck={false}
                readOnly={!!pending()}
                value={path()}
                onInput={(e) => {
                  setPath(e.currentTarget.value);
                  setRootError("");
                }}
              />
            )}
          </SettingRow>
          <SettingRow
            id="instructions"
            label="Guidance"
            purpose="Added to each new workspace's AGENTS.md."
            error={guidanceError()}
          >
            {(aria) => (
              <textarea
                {...aria}
                placeholder="Instructions for coding agents"
                readOnly={!!pending()}
                value={instructions()}
                onInput={(e) => {
                  setInstructions(e.currentTarget.value);
                  setGuidanceError("");
                }}
              />
            )}
          </SettingRow>
        </Show>
        {/* Applies at once, so it never makes the form dirty. */}
        <SettingRow id="appearance" label="Appearance" group>
          {(aria) => <AppearancePicker aria={aria} />}
        </SettingRow>
        <Show when={settings() && (rootChanged() || guidanceChanged())}>
          <div class="actions settings-actions">
            <Button disabled={!!pending()} onClick={discard}>
              Discard
            </Button>
            <Button
              type="submit"
              variant="primary"
              busy={!!pending()}
              disabled={!!pending() || invalidPath()}
            >
              {pending() ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </Show>
      </form>
    </Show>
  );
}

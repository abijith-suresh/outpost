import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import type { Data } from "../../cli/src/protocol.js";
import { call, errorMessage } from "./api.js";
import { Dialog } from "./dialogs.js";
import { notify, type Problem, ProblemNotice } from "./feedback.js";
import { useManager } from "./inventory.js";

function pathSeparator(root: string) {
  return /^[A-Za-z]:\\|^\\\\/.test(root) ? "\\" : "/";
}

export function SettingsView(props: { active: boolean }) {
  const { mutate, pending } = useManager();
  const [settings, setSettings] = createSignal<Data<"config show">>();
  const [loadError, setLoadError] = createSignal("");
  const [rootDraft, setRootDraft] = createSignal<string>();
  const [guidanceDraft, setGuidanceDraft] = createSignal<string>();
  const [rootError, setRootError] = createSignal<Problem>();
  const [guidanceError, setGuidanceError] = createSignal<Problem>();
  const [clearing, setClearing] = createSignal(false);
  const path = () => rootDraft() ?? settings()?.worktreesRoot ?? "";
  const instructions = () => guidanceDraft() ?? settings()?.extraInstructions ?? "";
  let request: AbortController | undefined;

  async function load() {
    request?.abort();
    const controller = new AbortController();
    request = controller;
    try {
      const saved = await call("config show", {}, controller.signal);
      if (controller.signal.aborted) return;
      setSettings(saved);
      setLoadError("");
    } catch (error) {
      if (!controller.signal.aborted) setLoadError(errorMessage(error));
    }
  }
  createEffect(() => {
    if (props.active) void load();
    onCleanup(() => request?.abort());
  });

  async function saveRoot() {
    setRootError(undefined);
    request?.abort();
    const draft = path();
    try {
      const result = await mutate(
        "config set",
        { worktreesRoot: draft.trim() },
        "Saving worktrees root…"
      );
      setSettings((old) => old && { ...old, ...result });
      if (rootDraft() === draft) setRootDraft(undefined);
      notify("Saved the root for future workspaces.");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return notify("Cancelled.");
      setRootError({ text: errorMessage(error) });
    }
  }

  async function saveGuidance(text: string) {
    setGuidanceError(undefined);
    request?.abort();
    const draft = guidanceDraft();
    await mutate("guidance set", { text }, text ? "Saving guidance…" : "Removing guidance…");
    setSettings((old) => old && { ...old, extraInstructions: text });
    if (guidanceDraft() === draft) setGuidanceDraft(undefined);
    notify(
      text ? "Saved guidance for future workspaces." : "Cleared guidance for future workspaces."
    );
    setClearing(false);
  }

  async function saveText() {
    try {
      await saveGuidance(instructions());
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return notify("Cancelled.");
      setGuidanceError({ text: errorMessage(error) });
    }
  }

  const rootChanged = () => !!settings() && path().trim() !== settings()?.worktreesRoot;
  const guidanceChanged = () => !!settings() && instructions() !== settings()?.extraInstructions;
  const exampleRoot = () => {
    const draft = path().trim();
    const root = /^(?:[A-Za-z]:[\\/]|[\\/])/.test(draft)
      ? draft
      : (settings()?.worktreesRoot ?? "");
    return root.replace(/[\\/]+$/, "");
  };

  return (
    <Show when={props.active}>
      <h1>Settings</h1>
      <p class="muted">
        Settings apply to workspaces you create after saving. Existing workspaces keep their folders
        and their AGENTS.md.
      </p>
      <Show when={loadError()}>
        <div class="notice" role="alert">
          Settings could not be loaded. {loadError()}
          <button type="button" onClick={load}>
            Try again
          </button>
        </div>
      </Show>
      <Show
        when={settings()}
        fallback={
          <Show when={!loadError()}>
            <p class="muted">Loading settings…</p>
          </Show>
        }
      >
        {(s) => (
          <>
            <section aria-labelledby="root-heading">
              <h2 id="root-heading">Worktrees root</h2>
              <p>
                The folder where Outpost creates new ticket workspaces. Each ticket gets its own
                folder here, with one worktree per repository inside it.
              </p>
              <Show when={exampleRoot()}>
                {(root) => (
                  <p class="example">
                    For example, creating TCK-1234 for pricing-service makes{" "}
                    <code>
                      {[root(), "TCK-1234", "pricing-service"].join(pathSeparator(root()))}
                    </code>
                    .
                  </p>
                )}
              </Show>
              <label for="worktree-root">Folder path</label>
              <input
                id="worktree-root"
                aria-describedby="worktree-root-hint"
                spellcheck={false}
                value={path()}
                onInput={(e) =>
                  setRootDraft(
                    e.currentTarget.value === s().worktreesRoot ? undefined : e.currentTarget.value
                  )
                }
              />
              <p id="worktree-root-hint" class="hint">
                Use a full path. Existing workspaces stay where they are.
              </p>
              <ProblemNotice problem={rootError()} onDismiss={() => setRootError(undefined)} />
              <div class="actions">
                <button
                  type="button"
                  class="primary"
                  disabled={!!pending() || !rootChanged() || !path().trim()}
                  onClick={saveRoot}
                >
                  {pending()?.name === "config set" ? "Saving…" : "Save root"}
                </button>
                <Show when={rootChanged()}>
                  <button
                    type="button"
                    disabled={!!pending()}
                    onClick={() => setRootDraft(undefined)}
                  >
                    Undo changes
                  </button>
                </Show>
              </div>
            </section>
            <section aria-labelledby="guidance-heading">
              <h2 id="guidance-heading">Extra guidance</h2>
              <p>
                Notes for coding agents. Outpost adds this text to the AGENTS.md file at the top of
                each new workspace folder, under an “Additional Instructions” heading.
              </p>
              <p class="example">
                For example: <code>Run npm test in each repository before committing.</code>
              </p>
              <label for="instructions">Guidance text</label>
              <textarea
                id="instructions"
                aria-describedby="instructions-hint"
                placeholder="Run npm test in each repository before committing."
                value={instructions()}
                onInput={(e) =>
                  setGuidanceDraft(
                    e.currentTarget.value === s().extraInstructions
                      ? undefined
                      : e.currentTarget.value
                  )
                }
              />
              <p id="instructions-hint" class="hint">
                Saved exactly as written. Only workspaces created after you save get it. To stop
                adding it, choose Remove guidance, or empty the box and save.
              </p>
              <ProblemNotice
                problem={guidanceError()}
                onDismiss={() => setGuidanceError(undefined)}
              />
              <div class="actions">
                <button
                  type="button"
                  class="primary"
                  disabled={!!pending() || !guidanceChanged()}
                  onClick={saveText}
                >
                  {pending()?.name === "guidance set" && !clearing() ? "Saving…" : "Save guidance"}
                </button>
                <Show when={guidanceChanged()}>
                  <button
                    type="button"
                    disabled={!!pending()}
                    onClick={() => setGuidanceDraft(undefined)}
                  >
                    Undo changes
                  </button>
                </Show>
                <button
                  type="button"
                  class="danger"
                  disabled={!!pending() || !s().extraInstructions}
                  onClick={() => setClearing(true)}
                >
                  Remove guidance
                </button>
              </div>
            </section>
          </>
        )}
      </Show>
      <Show when={clearing()}>
        <Dialog kind="clear" onClose={() => setClearing(false)} onConfirm={() => saveGuidance("")}>
          <p>
            Workspaces created from now on will not include this guidance. Existing workspaces keep
            their AGENTS.md as it is.
          </p>
        </Dialog>
      </Show>
    </Show>
  );
}

import { createSignal, Show } from "solid-js";
import { api, errorMessage, type OperationInput, type Settings } from "./api";
import { type Problem, ProblemAt } from "./feedback";
import type { SubmitOptions } from "./operations";

export function pathSeparator(root: string) {
  return /^[A-Za-z]:\\|^\\\\/.test(root) ? "\\" : "/";
}

/**
 * Saved settings plus the two drafts. Fields the user has not edited follow the latest
 * saved value; edited fields keep their text. After a save, `saved` names the field and
 * the text it held when submitted: that field shows the stored value unless the user
 * typed something newer while the save was in flight.
 */
export function createSettingsState() {
  const [settings, setSettings] = createSignal<Settings>();
  const [loadError, setLoadError] = createSignal("");
  const [path, setPath] = createSignal("");
  const [instructions, setInstructions] = createSignal("");

  async function loadSettings(saved?: { field: "root" | "guidance"; draft: string }) {
    try {
      const previous = settings();
      const latest = await api.settings();
      setSettings(latest);
      setLoadError("");
      const after = (field: "root" | "guidance", draft: string) =>
        saved?.field === field && draft === saved.draft;
      if (!previous || after("root", path()) || path() === previous.worktreesRoot)
        setPath(latest.worktreesRoot);
      if (
        !previous ||
        after("guidance", instructions()) ||
        instructions() === previous.extraInstructions
      )
        setInstructions(latest.extraInstructions);
    } catch (e) {
      setLoadError(errorMessage(e));
    }
  }

  const rootChanged = () => !!settings() && path().trim() !== settings()?.worktreesRoot;
  const guidanceChanged = () => !!settings() && instructions() !== settings()?.extraInstructions;
  /** Loads on entering Settings unless an unsaved edit is already on screen. */
  const loadIfUnedited = () => {
    if (!settings() || (!rootChanged() && !guidanceChanged())) void loadSettings();
  };
  const exampleRoot = () => {
    const draft = path().trim();
    const root = /^(?:[A-Za-z]:[\\/]|[\\/])/.test(draft)
      ? draft
      : (settings()?.worktreesRoot ?? "");
    return root.replace(/[\\/]+$/, "");
  };

  return {
    settings,
    setSettings,
    loadError,
    path,
    setPath,
    instructions,
    setInstructions,
    loadSettings,
    loadIfUnedited,
    rootChanged,
    guidanceChanged,
    exampleRoot,
  };
}
export type SettingsState = ReturnType<typeof createSettingsState>;

export function SettingsView(props: {
  state: SettingsState;
  problem: Problem | undefined;
  busy: boolean;
  activeKind: OperationInput["kind"] | undefined;
  onDismissProblem: () => void;
  submit: (input: OperationInput, options?: SubmitOptions) => Promise<void>;
  onRemoveGuidance: () => void;
}) {
  const state = props.state;
  const saveRoot = (revision: string) =>
    void props.submit(
      { kind: "set-future-root", absolutePath: state.path().trim() },
      { revision, draft: state.path() }
    );
  const saveGuidance = (revision: string) =>
    void props.submit(
      state.instructions()
        ? { kind: "set-instructions", text: state.instructions() }
        : { kind: "clear-instructions" },
      { revision, draft: state.instructions() }
    );
  return (
    <>
      <h1>Settings</h1>
      <p class="muted">
        Settings apply to workspaces you create after saving. Existing workspaces keep their folders
        and their AGENTS.md.
      </p>
      <Show when={state.loadError()}>
        <div class="notice" role="alert">
          Settings could not be loaded. {state.loadError()}
          <button type="button" onClick={() => void state.loadSettings()}>
            Try again
          </button>
        </div>
      </Show>
      <Show
        when={state.settings()}
        fallback={
          <Show when={!state.loadError()}>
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
              <Show when={state.exampleRoot()}>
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
                value={state.path()}
                onInput={(e) => state.setPath(e.currentTarget.value)}
              />
              <p id="worktree-root-hint" class="hint">
                Use a full path. Existing workspaces stay where they are.
              </p>
              <ProblemAt place="root" problem={props.problem} onDismiss={props.onDismissProblem} />
              <div class="actions">
                <button
                  type="button"
                  class="primary"
                  disabled={props.busy || !state.rootChanged() || !state.path().trim()}
                  onClick={() => saveRoot(s().revision)}
                >
                  {props.busy && props.activeKind === "set-future-root" ? "Saving…" : "Save root"}
                </button>
                <Show when={state.rootChanged()}>
                  <button
                    type="button"
                    disabled={props.busy}
                    onClick={() => state.setPath(s().worktreesRoot)}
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
                value={state.instructions()}
                onInput={(e) => state.setInstructions(e.currentTarget.value)}
              />
              <p id="instructions-hint" class="hint">
                Saved exactly as written. Only workspaces created after you save get it. To stop
                adding it, choose Remove guidance, or empty the box and save.
              </p>
              <ProblemAt
                place="guidance"
                problem={props.problem}
                onDismiss={props.onDismissProblem}
              />
              <div class="actions">
                <button
                  type="button"
                  class="primary"
                  disabled={props.busy || !state.guidanceChanged()}
                  onClick={() => saveGuidance(s().revision)}
                >
                  {props.busy && props.activeKind === "set-instructions"
                    ? "Saving…"
                    : "Save guidance"}
                </button>
                <Show when={state.guidanceChanged()}>
                  <button
                    type="button"
                    disabled={props.busy}
                    onClick={() => state.setInstructions(s().extraInstructions)}
                  >
                    Undo changes
                  </button>
                </Show>
                <button
                  type="button"
                  class="danger"
                  disabled={props.busy || !s().extraInstructions}
                  onClick={props.onRemoveGuidance}
                >
                  Remove guidance
                </button>
              </div>
            </section>
          </>
        )}
      </Show>
    </>
  );
}

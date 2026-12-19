import { createSignal, onCleanup, Show } from "solid-js";
import { render } from "solid-js/web";
import { call, errorMessage, session, setSession } from "./api.js";
import { Dialog } from "./dialogs.js";
import { ProblemNotice, Progress, pageProblem, setPageProblem, Toasts } from "./feedback.js";
import { createManager, Manager, type Section } from "./inventory.js";
import { RepositoriesView } from "./repositories.js";
import { SettingsView } from "./settings.js";
import { Brand, Navigation } from "./shell.js";
import { WorkspacesView } from "./workspaces.js";
import "./style.css";

function App() {
  const [stopped, setStopped] = createSignal(false);
  const [pairError, setPairError] = createSignal("");
  const problem = () =>
    pairError() || (session() === null && "This page is no longer paired with the manager.");
  async function pair() {
    const proof = new URLSearchParams(location.hash.slice(1)).get("pair");
    history.replaceState(null, "", location.pathname + location.search);
    if (!proof) return;
    try {
      setSession(await call("pair", { proof }));
      setPairError("");
    } catch (error) {
      setPairError(errorMessage(error));
    }
  }
  window.addEventListener("hashchange", pair);
  onCleanup(() => window.removeEventListener("hashchange", pair));
  void pair();

  async function stop() {
    await call("daemon stop", {});
    setStopped(true);
    setSession(undefined);
  }

  return (
    <Show
      when={session()}
      keyed
      fallback={
        <main class="pair">
          <Brand />
          <Show
            when={stopped()}
            fallback={
              <>
                <h1>Connect to the manager</h1>
                <p>
                  Open this page from a pairing link. Each link pairs one page. Run outpost ui for a
                  new link.
                </p>
                <Show when={problem()}>
                  <p class="notice" role="alert">
                    {problem()}
                  </p>
                </Show>
              </>
            }
          >
            <h1>Manager stopped</h1>
            <p>
              The manager is shutting down. It exits after any action still in progress ends. Your
              repositories, workspaces and settings stay as they are.
            </p>
            <p>You can close this tab. Start the manager again from Outpost when you need it.</p>
          </Show>
        </main>
      }
    >
      {(_session) => <Home onStop={stop} />}
    </Show>
  );
}

function Home(props: { onStop: () => Promise<void> }) {
  const [section, setSection] = createSignal<Section>("repositories");
  const [stopOpen, setStopOpen] = createSignal(false);
  const manager = createManager(section);
  let main: HTMLElement | undefined;
  return (
    <Manager.Provider value={manager}>
      <div class="shell">
        <button type="button" class="skip" onClick={() => main?.focus()}>
          Skip to content
        </button>
        <Navigation section={section()} onGo={setSection} onStop={() => setStopOpen(true)} />
        <main ref={main} tabindex="-1">
          <ProblemNotice problem={pageProblem()} onDismiss={() => setPageProblem(undefined)} />
          <Progress />
          <RepositoriesView active={section() === "repositories"} />
          <Show when={section() === "workspaces"}>
            <WorkspacesView />
          </Show>
          <SettingsView active={section() === "settings"} />
        </main>
      </div>
      <Toasts />
      <Show when={stopOpen()}>
        <Dialog kind="stop" onClose={() => setStopOpen(false)} onConfirm={props.onStop}>
          <p>
            Stopping shuts down this local manager and closes this page's connection. Your
            repositories, workspaces and settings stay as they are.
          </p>
          <Show
            when={manager.pending()}
            fallback={<p>The manager exits after any action still in progress ends.</p>}
          >
            <p class="notice warn">
              An action from this page is still running. Wait for it to finish before stopping.
            </p>
          </Show>
        </Dialog>
      </Show>
    </Manager.Provider>
  );
}

render(App, document.getElementById("root") as HTMLElement);

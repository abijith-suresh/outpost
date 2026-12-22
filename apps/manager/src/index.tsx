import { createSignal, Match, Show, Switch } from "solid-js";
import { render } from "solid-js/web";
import { connect, connection, keepAlive, watchConnection } from "./api.js";
import { ProblemNotice, pageProblem, setPageProblem, Toasts } from "./feedback.js";
import { createManager, Manager, type Section } from "./inventory.js";
import { RepositoriesView } from "./repositories.js";
import { SettingsView } from "./settings.js";
import { Brand, Navigation } from "./shell.js";
import { WorkspacesView } from "./workspaces.js";
import "./style.css";
import "./ui/ui.css";

function App() {
  watchConnection();
  void connect();
  return (
    <Switch>
      <Match when={connection().state === "ready" && connection()} keyed>
        {(_ready) => <Home />}
      </Match>
      <Match when={connection().state === "stopped"}>
        <main class="pair">
          <Brand />
          <h1>Outpost stopped</h1>
          <p>
            Run <code>outpost ui</code> to open it again.
          </p>
        </main>
      </Match>
      <Match
        when={(() => {
          const current = connection();
          return current.state === "unpaired" && current;
        })()}
      >
        {(unpaired) => (
          <main class="pair">
            <Brand />
            <h1>Open Outpost</h1>
            <Show
              when={unpaired().linkRefused}
              fallback={
                <p>
                  Run <code>outpost ui</code> to open it.
                </p>
              }
            >
              <p class="notice" role="alert">
                This link was already used or has expired. Run <code>outpost ui</code> for a new
                one.
              </p>
            </Show>
          </main>
        )}
      </Match>
    </Switch>
  );
}

function Home() {
  const [section, setSection] = createSignal<Section>("workspaces");
  const manager = createManager(section);
  keepAlive();
  let main: HTMLElement | undefined;
  return (
    <Manager.Provider value={manager}>
      <div class="shell">
        <button type="button" class="skip" onClick={() => main?.focus()}>
          Skip to content
        </button>
        <Navigation section={section()} onGo={setSection} />
        <main ref={main} tabindex="-1">
          <ProblemNotice problem={pageProblem()} onDismiss={() => setPageProblem(undefined)} />
          <RepositoriesView active={section() === "repositories"} />
          <Show when={section() === "workspaces"}>
            <WorkspacesView />
          </Show>
          <SettingsView active={section() === "settings"} />
        </main>
      </div>
      <Toasts />
    </Manager.Provider>
  );
}

render(App, document.getElementById("root") as HTMLElement);

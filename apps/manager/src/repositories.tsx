import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { Repository } from "../../cli/src/protocol.js";
import { ApiError, call } from "./api.js";
import { AddRepositoryDialog, EditRepositoryDialog } from "./dialogs.js";
import { ListNotice, notify } from "./feedback.js";
import { Icon } from "./icons.js";
import { useManager } from "./inventory.js";
import { remoteInfo } from "./remote.js";
import { Button } from "./ui/button.js";
import { CopyButton } from "./ui/copy-button.js";
import { Dialog } from "./ui/dialog.js";
import { Menu } from "./ui/menu.js";
import { EmptyState, PageHeader } from "./ui/page.js";
import { Path } from "./ui/path.js";

/** Why a repository can't be removed: the workspaces that use it, or Outpost's own words. */
type InUse = { tickets: readonly string[] } | { message: string };
type Action =
  { kind: "add" } | { kind: "edit"; repo: Repository } | { kind: "remove"; repo: Repository };

const and = (items: readonly string[]) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

export function RepositoriesView(props: { active: boolean }) {
  const { repos, pending, mutate } = useManager();
  const [search, setSearch] = createSignal("");
  const [selected, setSelected] = createSignal<string[]>([]);
  const [dialog, setDialog] = createSignal<Action>();
  const close = () => setDialog(undefined);
  const disabled = () => !!pending() || !repos.list.items || !!repos.list.error;
  let searchBox: HTMLInputElement | undefined;

  const tags = createMemo(() =>
    [...new Set(repos.list.items?.flatMap((repo) => repo.tags))].sort()
  );
  // Editing or removing a repository can remove the last use of a tag.
  createEffect(() => {
    const available = tags();
    setSelected((current) =>
      current.length ? current.filter((tag) => available.includes(tag)) : current
    );
  });
  const matches = createMemo(() => {
    const term = search().trim().toLowerCase();
    return repos.list.items?.filter(
      (repo) =>
        selected().every((tag) => repo.tags.includes(tag)) &&
        (!term ||
          repo.id.toLowerCase().includes(term) ||
          repo.tags.some((tag) => tag.includes(term)) ||
          remoteInfo(repo.remoteUrl)?.url.toLowerCase().includes(term))
    );
  });

  function clear() {
    setSearch("");
    setSelected([]);
    searchBox?.focus();
  }

  function Tag(props: { name: string }) {
    const pressed = () => selected().includes(props.name);
    return (
      <button
        type="button"
        class="repository-tag"
        aria-pressed={pressed()}
        onClick={() =>
          setSelected(
            pressed() ? selected().filter((tag) => tag !== props.name) : [...selected(), props.name]
          )
        }
      >
        <span class="chip">
          <Show when={pressed()}>
            <Icon name="check" size={12} />
          </Show>
          {props.name}
        </span>
      </button>
    );
  }

  function AddButton() {
    return (
      <Button variant="primary" disabled={disabled()} onClick={() => setDialog({ kind: "add" })}>
        Add repository
      </Button>
    );
  }

  function Row(row: { repo: Repository }) {
    const r = row.repo;
    const remote = createMemo(() => remoteInfo(r.remoteUrl));
    const base = () => r.baseBranch ?? r.defaultBranch;
    let element!: HTMLDivElement;
    onCleanup(() => {
      if (element.contains(document.activeElement)) document.querySelector("main")?.focus();
    });
    // Diff against what the user opened, even if a background refresh changes the row.
    const snapshot = () => ({ ...r, tags: [...r.tags] });
    return (
      <div class="row repository-row" ref={element}>
        <div class="repository-heading">
          <strong>{r.id}</strong>
          <For each={r.tags}>{(tag) => <Tag name={tag} />}</For>
        </div>
        <Menu
          label={`Actions for ${r.id}`}
          disabled={disabled()}
          items={[
            { label: "Edit", onSelect: () => setDialog({ kind: "edit", repo: snapshot() }) },
            "separator",
            {
              label: "Remove…",
              danger: true,
              onSelect: () => setDialog({ kind: "remove", repo: snapshot() }),
            },
          ]}
        />
        <div class="repository-remote">
          <Show when={base()}>
            {(name) => (
              <span
                class="mono repository-base"
                title={r.baseBranch ? "Base branch" : "The remote's default branch"}
              >
                {name()}
              </span>
            )}
          </Show>
          <Show when={remote()}>
            {(info) => (
              <span class="repository-url">
                <Show
                  when={info().file}
                  fallback={
                    <span class="mono" title={info().url}>
                      <bdi dir="ltr">{info().label}</bdi>
                    </span>
                  }
                >
                  <Path path={info().label} />
                </Show>
                <CopyButton value={info().url} label={`Copy remote URL for ${r.id}`} />
              </span>
            )}
          </Show>
        </div>
      </div>
    );
  }

  /** Opens at once while Outpost checks in the background whether a workspace uses it. */
  function RemoveDialog(action: { repo: Repository }) {
    const id = action.repo.id;
    const [state, setState] = createSignal<"checking" | "ready" | InUse>("checking");
    const controller = new AbortController();
    onCleanup(() => controller.abort());

    /** Shows which workspaces still use the repository when Outpost refuses for that reason. */
    async function inUse(error: unknown) {
      if (!(error instanceof ApiError) || error.failure.reason !== "repo-in-use") return false;
      // The daemon's message is written for the CLI; the workspace list names the users plainly.
      const listed = await call("list", {}, controller.signal).catch(() => undefined);
      const tickets = (listed?.workspaces ?? []).flatMap((w) =>
        w.state === "recorded" && w.members.some((m) => m.id === id) ? [w.ticket] : []
      );
      if (!controller.signal.aborted)
        setState(tickets.length ? { tickets } : { message: error.message });
      return true;
    }

    // Any other failed check leaves Remove to report its own failure.
    call("repo remove", { id, dryRun: true }, controller.signal).then(
      () => setState("ready"),
      async (error) => {
        if (!controller.signal.aborted && !(await inUse(error))) setState("ready");
      }
    );

    async function remove() {
      try {
        await mutate("repo remove", { id, dryRun: false }, `Removing ${id}…`);
      } catch (error) {
        // Another client may have created a workspace with it since the check.
        if (await inUse(error)) return;
        throw error;
      }
      notify(`Removed ${id}.`);
      close();
    }

    const blocked = () => {
      const current = state();
      return typeof current === "object" ? current : undefined;
    };
    return (
      <Dialog
        title="Remove repository"
        subject={id}
        confirm={blocked() ? undefined : ["Remove repository", "Removing…"]}
        danger
        progress={false}
        waiting={state() === "checking"}
        onClose={close}
        onConfirm={remove}
      >
        <Show when={blocked()} fallback={<p>Its local copy and branches stay on disk.</p>}>
          {(use) => (
            <p>
              {(() => {
                const current = use();
                if ("message" in current) return current.message;
                const those = current.tickets.length === 1 ? "that workspace" : "those workspaces";
                return `Used by ${and(current.tickets)}. Remove ${those} first.`;
              })()}
            </p>
          )}
        </Show>
      </Dialog>
    );
  }

  return (
    <Show when={props.active}>
      <PageHeader title="Repositories">
        <Show when={repos.list.items?.length}>
          <AddButton />
        </Show>
      </PageHeader>
      <ListNotice what="repositories" list={repos.list} />
      <Show
        when={repos.list.items}
        fallback={!repos.list.error && <p class="muted">Loading repositories…</p>}
      >
        <Show
          when={repos.list.items?.length}
          fallback={
            <EmptyState text="No repositories yet.">
              <AddButton />
            </EmptyState>
          }
        >
          <div class="repository-filters">
            <input
              type="search"
              ref={searchBox}
              aria-label="Search repositories"
              placeholder="Search"
              value={search()}
              onInput={(e) => setSearch(e.currentTarget.value)}
            />
            <Show when={tags().length}>
              <fieldset class="repository-tags">
                <legend class="visually-hidden">Filter by tag</legend>
                <For each={tags()}>{(tag) => <Tag name={tag} />}</For>
              </fieldset>
            </Show>
            <Show when={(selected().length || search()) && matches()?.length}>
              <Button variant="ghost" size="sm" onClick={clear}>
                Clear
              </Button>
            </Show>
          </div>
          <Show
            when={matches()?.length}
            fallback={
              <EmptyState text="No repositories match.">
                <Button onClick={clear}>Clear filters</Button>
              </EmptyState>
            }
          >
            <div class="list repository-list">
              <For each={matches()}>{(repo) => <Row repo={repo} />}</For>
            </div>
          </Show>
        </Show>
      </Show>
      <Show when={dialog()} keyed>
        {(action) =>
          action.kind === "add" ? (
            <AddRepositoryDialog onClose={close} />
          ) : action.kind === "edit" ? (
            <EditRepositoryDialog repo={action.repo} onClose={close} />
          ) : (
            <RemoveDialog repo={action.repo} />
          )
        }
      </Show>
    </Show>
  );
}

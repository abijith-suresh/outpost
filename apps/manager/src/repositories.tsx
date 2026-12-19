import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { Repository } from "../../cli/src/protocol.js";
import { AddRepositoryDialog, Dialog, EditRepositoryDialog } from "./dialogs.js";
import { copy, ListNotice, notify } from "./feedback.js";
import { useManager } from "./inventory.js";

type Action = { kind: "add" } | { kind: "edit" | "unregister"; repo: Repository };

export function RepositoriesView(props: { active: boolean }) {
  const { repos, pending, mutate } = useManager();
  const [search, setSearch] = createSignal("");
  const [tagFilter, setTagFilter] = createSignal("");
  const [groupTags, setGroupTags] = createSignal(false);
  const [detail, setDetail] = createSignal("");
  const [actions, setActions] = createSignal("");
  const [dialog, setDialog] = createSignal<Action>();
  const close = () => setDialog(undefined);
  const disabled = () => !!pending() || !repos.list.items || !!repos.list.error;

  const groups = createMemo(() => {
    const terms = tagFilter()
      .split(",")
      .map((tag) => tag.trim().toLowerCase())
      .filter(Boolean);
    const term = search().toLocaleLowerCase();
    const result = new Map<string, Repository[]>();
    for (const repo of repos.list.items ?? []) {
      if (
        !repo.id.toLocaleLowerCase().includes(term) ||
        !terms.every((tag) => repo.tags.includes(tag))
      )
        continue;
      for (const tag of groupTags() && repo.tags.length ? repo.tags : [""]) {
        const group = result.get(tag);
        if (group) group.push(repo);
        else result.set(tag, [repo]);
      }
    }
    return result;
  });
  const headings = () =>
    [...groups().keys()].sort((a, b) => (!a ? 1 : !b ? -1 : a.localeCompare(b)));

  async function unregister(id: string) {
    await mutate("repo remove", { id, dryRun: false }, `Unregistering ${id}…`);
    notify(`Unregistered ${id}. Its storage was kept.`);
    close();
  }

  function Row(row: { repo: Repository }) {
    const r = row.repo;
    let toggle!: HTMLButtonElement;
    onCleanup(() => {
      if (toggle.closest(".row")?.contains(document.activeElement))
        document.querySelector("main")?.focus();
    });
    function open(kind: "edit" | "unregister") {
      if (toggle.getClientRects().length) toggle.focus();
      setActions("");
      // Diff against what the user opened, even if a background refresh changes the row.
      setDialog({ kind, repo: { ...r, tags: [...r.tags] } });
    }
    return (
      <div class="row">
        <div>
          <button
            type="button"
            class="text"
            aria-expanded={detail() === r.id}
            onClick={() => setDetail(detail() === r.id ? "" : r.id)}
          >
            {r.id}
          </button>
          <div class="meta mono">{r.remoteUrl}</div>
          <div class="meta">
            Default base: {r.baseBranch ?? "remote HEAD"} ·{" "}
            {r.store.initialized ? "Store initialized" : "Store not created yet"}
            {detail() === r.id && (
              <>
                {" "}
                · Added {r.addedAt}
                <button type="button" onClick={() => copy(r.remoteUrl)}>
                  Copy URL
                </button>
              </>
            )}
          </div>
          <Show when={r.tags.length > 0}>
            <ul class="chips static" aria-label={`Tags for ${r.id}`}>
              <For each={r.tags}>{(tag) => <li class="chip">{tag}</li>}</For>
            </ul>
          </Show>
        </div>
        <fieldset
          class="repository-actions"
          aria-label={`Actions for ${r.id}`}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setActions("");
              toggle.focus();
            }
          }}
        >
          <button
            type="button"
            ref={toggle}
            class="mobile-actions-toggle"
            aria-label={`Actions for ${r.id}`}
            aria-expanded={actions() === r.id}
            onClick={() => setActions(actions() === r.id ? "" : r.id)}
          >
            Actions
          </button>
          <div class="actions" classList={{ "mobile-open": actions() === r.id }}>
            <button type="button" disabled={disabled()} onClick={() => open("edit")}>
              Edit
            </button>
            <button type="button" disabled={disabled()} onClick={() => open("unregister")}>
              Unregister
            </button>
          </div>
        </fieldset>
      </div>
    );
  }

  return (
    <Show when={props.active}>
      <div class="title">
        <h1>Repositories</h1>
        <div class="actions">
          <button
            type="button"
            class="primary"
            disabled={disabled()}
            onClick={() => setDialog({ kind: "add" })}
          >
            Add repository
          </button>
        </div>
      </div>
      <p class="muted">
        Registered remotes. Each store is created by the first workspace that uses it.
      </p>
      <ListNotice list={repos.list} retry={repos.load} />
      <div class="filters">
        <label>
          Search loaded repositories
          <input value={search()} onInput={(e) => setSearch(e.currentTarget.value)} />
        </label>
        <label>
          Filter by tags
          <input
            value={tagFilter()}
            onInput={(e) => setTagFilter(e.currentTarget.value)}
            placeholder="tag, another tag"
          />
        </label>
        <button type="button" aria-pressed={groupTags()} onClick={() => setGroupTags(!groupTags())}>
          Group by tag
        </button>
      </div>
      <div class="list">
        <Show
          when={repos.list.items}
          fallback={!repos.list.error && <p>Loading recorded repositories…</p>}
        >
          <For
            each={headings()}
            fallback={
              <p>
                {search().trim() || tagFilter().trim()
                  ? "No repositories match these filters."
                  : "No repositories registered."}
              </p>
            }
          >
            {(heading) => (
              <>
                <Show when={groupTags()}>
                  <h2 class="group-heading">{heading || "Untagged"}</h2>
                </Show>
                <For each={groups().get(heading)}>{(repo) => <Row repo={repo} />}</For>
              </>
            )}
          </For>
        </Show>
      </div>
      <Show when={dialog()} keyed>
        {(action) =>
          action.kind === "add" ? (
            <AddRepositoryDialog onClose={close} />
          ) : action.kind === "edit" ? (
            <EditRepositoryDialog repo={action.repo} onClose={close} />
          ) : (
            <Dialog
              kind="unregister"
              subject={action.repo.id}
              onClose={close}
              onConfirm={() => unregister(action.repo.id)}
            >
              <p>
                Unregistering keeps the repository store, its branches and objects. A repository
                used by a workspace cannot be unregistered.
              </p>
            </Dialog>
          )
        }
      </Show>
    </Show>
  );
}

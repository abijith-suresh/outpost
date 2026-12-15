import { createSignal, For, Show } from "solid-js";
import type { Repository, Snapshot } from "./api";
import { SnapshotNotice } from "./feedback";

/**
 * Filter and row-expansion state for the repositories list. Kept outside the view so
 * returning to this section keeps the filters the user set.
 */
export function createRepositoryList() {
  const [search, setSearch] = createSignal("");
  const [tagFilter, setTagFilter] = createSignal("");
  const [groupTags, setGroupTags] = createSignal(false);
  const [repoDetail, setRepoDetail] = createSignal("");
  const [repoActions, setRepoActions] = createSignal("");
  return {
    search,
    setSearch,
    tagFilter,
    setTagFilter,
    groupTags,
    setGroupTags,
    repoDetail,
    setRepoDetail,
    repoActions,
    setRepoActions,
  };
}
export type RepositoryList = ReturnType<typeof createRepositoryList>;

// Tags are stored lowercase, so filter terms are lowercased to match.
function filterTerms(value: string) {
  return value
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function visibleRepositories(snapshot: Snapshot | undefined, list: RepositoryList) {
  const terms = filterTerms(list.tagFilter());
  const repos = (snapshot?.repositories ?? []).filter(
    (repo) =>
      repo.id.toLocaleLowerCase().includes(list.search().toLocaleLowerCase()) &&
      terms.every((tag) => repo.tags.includes(tag))
  );
  if (!list.groupTags()) return repos.map((repo) => ({ repo, heading: "" }));
  const groups = new Map<string, typeof repos>();
  for (const repo of repos)
    for (const key of repo.tags.length ? repo.tags.map((tag) => `tag:${tag}`) : ["untagged"])
      groups.set(key, [...(groups.get(key) ?? []), repo]);
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([key, rows]) =>
      rows.map((repo, index) => ({
        repo,
        heading: index === 0 ? (key === "untagged" ? "Untagged" : key.slice(4)) : "",
      }))
    );
}

export function RepositoriesView(props: {
  snapshot: Snapshot | undefined;
  stale: string;
  writable: boolean;
  busy: boolean;
  list: RepositoryList;
  onAdd: () => void;
  onEdit: (repo: Repository) => void;
  onUnregister: (repo: Repository) => void;
  onRetry: () => void;
  onLoadMore: () => void;
  onCopy: (value: string | undefined) => void;
}) {
  const list = props.list;
  return (
    <>
      <div class="title">
        <h1>Repositories</h1>
        <div class="actions">
          <button
            type="button"
            class="primary"
            disabled={props.busy || !props.writable}
            onClick={props.onAdd}
          >
            Add repository
          </button>
        </div>
      </div>
      <p class="muted">
        Registered remotes. Each store is created by the first workspace that uses it.
      </p>
      <SnapshotNotice snapshot={props.snapshot} stale={props.stale} retry={props.onRetry} />
      <div class="filters">
        <label>
          Search loaded repositories
          <input value={list.search()} onInput={(e) => list.setSearch(e.currentTarget.value)} />
        </label>
        <label>
          Filter by tags
          <input
            value={list.tagFilter()}
            onInput={(e) => list.setTagFilter(e.currentTarget.value)}
            placeholder="tag, another tag"
          />
        </label>
        <button
          type="button"
          aria-pressed={list.groupTags()}
          onClick={() => list.setGroupTags(!list.groupTags())}
        >
          Group by tag
        </button>
      </div>
      <div class="list">
        <Show when={props.snapshot} fallback={<p>Loading recorded repositories…</p>}>
          <For
            each={visibleRepositories(props.snapshot, list)}
            fallback={
              <p>
                {list.search().trim() || list.tagFilter().trim()
                  ? "No repositories match these filters."
                  : "No repositories registered."}
              </p>
            }
          >
            {(entry) => {
              const r = entry.repo;
              return (
                <>
                  <Show when={entry.heading}>
                    <h2 class="group-heading">{entry.heading}</h2>
                  </Show>
                  <div class="row">
                    <div>
                      <button
                        type="button"
                        class="text"
                        aria-expanded={list.repoDetail() === r.handle}
                        onClick={() =>
                          list.setRepoDetail(list.repoDetail() === r.handle ? "" : r.handle)
                        }
                      >
                        {r.id}
                      </button>
                      <div class="meta mono">{r.remoteUrl}</div>
                      <div class="meta">
                        Default base: {r.baseBranch ?? "remote HEAD"} ·{" "}
                        {r.storeInitialized ? "Store initialized" : "Store not created yet"}
                        {list.repoDetail() === r.handle && (
                          <>
                            {" "}
                            · Added {r.addedAt}
                            <button type="button" onClick={() => props.onCopy(r.remoteUrl)}>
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
                          list.setRepoActions("");
                          event.currentTarget
                            .querySelector<HTMLButtonElement>(".mobile-actions-toggle")
                            ?.focus();
                        }
                      }}
                    >
                      <button
                        type="button"
                        class="mobile-actions-toggle"
                        data-focus-key={`${r.handle}:actions`}
                        aria-label={`Actions for ${r.id}`}
                        aria-expanded={list.repoActions() === r.handle}
                        onClick={() =>
                          list.setRepoActions(list.repoActions() === r.handle ? "" : r.handle)
                        }
                      >
                        Actions
                      </button>
                      <div
                        class="actions"
                        classList={{ "mobile-open": list.repoActions() === r.handle }}
                      >
                        <button
                          type="button"
                          data-focus-key={`${r.handle}:edit`}
                          disabled={props.busy || !props.writable}
                          onClick={() => props.onEdit(r)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          data-focus-key={`${r.handle}:unregister`}
                          disabled={props.busy || !props.writable}
                          onClick={() => props.onUnregister(r)}
                        >
                          Unregister
                        </button>
                      </div>
                    </fieldset>
                  </div>
                </>
              );
            }}
          </For>
        </Show>
      </div>
      <Show when={props.snapshot?.nextCursor}>
        <p class="muted">Filters apply to loaded repositories.</p>
        <button type="button" onClick={props.onLoadMore}>
          Load more
        </button>
      </Show>
    </>
  );
}

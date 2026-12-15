import { createEffect, createSignal, onCleanup, untrack } from "solid-js";
import { errorMessage, fetchSnapshotPages, type RecordedWorkspace, type Snapshot } from "./api";

export type Section = "repositories" | "workspaces" | "settings";

/**
 * The recorded repositories and workspaces: one snapshot at a time, refreshed every
 * five seconds while the section is visible and no dialog is open. Settings load
 * through settings.tsx instead, so this poller leaves that section alone.
 */
export function createInventory(deps: {
  section: () => Section;
  session: () => boolean;
  stopped: () => boolean;
  dialog: () => string;
  onEnteredSettings: () => void;
}) {
  const [snapshot, setSnapshot] = createSignal<Snapshot>();
  const [stale, setStale] = createSignal("");
  const [detail, setDetail] = createSignal<RecordedWorkspace>();
  let loadedPages = 1;
  let controller: AbortController | undefined;

  async function load(cursor?: string) {
    if (deps.section() === "settings" || !deps.session() || deps.stopped()) return;
    controller?.abort();
    const c = new AbortController();
    controller = c;
    try {
      const data = await fetchSnapshotPages(deps.section() as "repositories" | "workspaces", {
        cursor,
        maxPages: cursor ? 1 : loadedPages,
        signal: c.signal,
      });
      if (cursor) loadedPages++;
      if (c.signal.aborted) return;
      setSnapshot((old) =>
        !cursor &&
        old &&
        old.revision === data.revision &&
        old.state === data.state &&
        old.notice === data.notice &&
        old.repositories.length === data.repositories.length &&
        old.workspaces.length === data.workspaces.length
          ? old
          : cursor && old
            ? {
                ...data,
                repositories: [...old.repositories, ...data.repositories],
                workspaces: [...old.workspaces, ...data.workspaces],
              }
            : data
      );
      const open = detail();
      const current = open && data.workspaces.find((w) => w.handle === open.handle);
      if (current?.state === "recorded") setDetail(current);
      setStale("");
    } catch (e) {
      if (!c.signal.aborted) setStale(errorMessage(e));
    }
  }

  createEffect(() => {
    const view = deps.section();
    const paired = deps.session();
    const halted = deps.stopped();
    controller?.abort();
    setSnapshot(undefined);
    loadedPages = 1;
    setDetail(undefined);
    let cancelled = false;
    let scheduled: number | undefined;
    onCleanup(() => {
      cancelled = true;
      if (scheduled !== undefined) clearTimeout(scheduled);
      controller?.abort();
    });
    if (!paired || halted) return;
    if (view === "settings") {
      untrack(() => deps.onEnteredSettings());
      return;
    }
    const tick = async () => {
      if (cancelled) return;
      if (document.visibilityState === "visible" && !untrack(deps.dialog)) await load();
      if (!cancelled) scheduled = window.setTimeout(tick, 5000);
    };
    void tick();
  });

  const visibility = () => {
    if (deps.stopped()) return;
    if (document.visibilityState === "hidden") controller?.abort();
    else void load();
  };
  document.addEventListener("visibilitychange", visibility);

  return { snapshot, setSnapshot, stale, detail, setDetail, load };
}
export type Inventory = ReturnType<typeof createInventory>;

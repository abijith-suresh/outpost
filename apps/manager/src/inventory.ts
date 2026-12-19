import {
  createContext,
  createEffect,
  createSignal,
  onCleanup,
  untrack,
  useContext,
} from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { Data, Input } from "../../cli/src/protocol.js";
import { ApiError, call, errorMessage } from "./api.js";

export type Section = "repositories" | "workspaces" | "settings";

function createList<T>(read: (signal: AbortSignal) => Promise<readonly T[]>, key: string) {
  const [list, setList] = createStore<{
    items?: readonly T[];
    error?: string;
    disconnected?: boolean;
    observedAt?: string;
  }>({});
  let request: AbortController | undefined;
  onCleanup(() => request?.abort());

  async function load() {
    request?.abort();
    const controller = new AbortController();
    request = controller;
    try {
      const items = await read(controller.signal);
      if (controller.signal.aborted) return;
      // Keep focused rows mounted across background refreshes.
      setList("items", reconcile(items, { key }));
      setList({ error: undefined, disconnected: false, observedAt: new Date().toISOString() });
    } catch (error) {
      if (controller.signal.aborted) return;
      setList({
        error: errorMessage(error),
        disconnected: !(error instanceof ApiError) || error.failure.reason === "daemon-unavailable",
      });
    } finally {
      if (request === controller) request = undefined;
    }
  }
  return {
    list,
    load,
    refresh: () => {
      if (!request) void load();
    },
  };
}

type Mutation = "repo add" | "repo set" | "repo remove" | "create" | "config set" | "guidance set";

export function createManager(section: () => Section) {
  const repos = createList(
    async (signal) => (await call("repo list", { tags: [] }, signal)).repositories,
    "id"
  );
  const workspaces = createList(
    async (signal) => (await call("list", {}, signal)).workspaces,
    "ticket"
  );
  const [pending, setPending] = createSignal<{
    name: Mutation;
    progress: string;
    controller: AbortController;
  }>();
  const [initialized, setInitialized] = createSignal(true);

  createEffect(() => {
    if (repos.list.items?.length !== 0) {
      setInitialized(true);
      return;
    }
    const request = new AbortController();
    onCleanup(() => request.abort());
    void call("config show", {}, request.signal).then(
      (config) => setInitialized(config.initialized),
      () => setInitialized(true)
    );
  });

  const [visible, setVisible] = createSignal(!document.hidden);
  const visibilityChanged = () => setVisible(!document.hidden);
  document.addEventListener("visibilitychange", visibilityChanged);
  onCleanup(() => document.removeEventListener("visibilitychange", visibilityChanged));

  createEffect(() => {
    const active = section();
    if (active === "settings" || !visible()) return;
    const current = active === "repositories" ? repos : workspaces;
    if (current.list.disconnected) return;
    function refresh() {
      if (!pending()) current.refresh();
    }
    untrack(refresh);
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    onCleanup(() => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    });
  });

  function warn(event: BeforeUnloadEvent) {
    event.preventDefault();
    event.returnValue = true;
  }
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    pending()?.controller.abort();
    window.removeEventListener("beforeunload", warn);
  });

  async function mutate<Name extends Mutation>(
    name: Name,
    input: Input<Name>,
    progress: string
  ): Promise<Data<Name>> {
    const controller = new AbortController();
    setPending({ name, progress, controller });
    window.addEventListener("beforeunload", warn);
    try {
      const result = await call(name, input, controller.signal);
      setInitialized(true);
      return result;
    } finally {
      window.removeEventListener("beforeunload", warn);
      setPending(undefined);
      if (!disposed) {
        void repos.load();
        void workspaces.load();
      }
    }
  }

  return { repos, workspaces, pending, mutate, initialized };
}

export const Manager = createContext<ReturnType<typeof createManager>>();
export function useManager() {
  const manager = useContext(Manager);
  if (!manager) throw new Error("Missing manager context.");
  return manager;
}

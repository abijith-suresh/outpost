import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { loadState, validateExtraInstructions, writeConfig } from "../config.js";
import { acquireHomeLock } from "../mutation-lock.js";
import { storePath } from "../repository-store.js";
import { listManifests, workspacePath } from "../workspace-manifest.js";
import { InvocationError } from "./context.js";

const FILE_LIMIT = 1048576;
const TOTAL_LIMIT = 16 * 1048576;
const ENTRY_LIMIT = 4096;

const unavailable = () =>
  new InvocationError({
    message:
      "Recorded metadata is unavailable, changed during the read or exceeds inspection limits. Preserve state and inspect with the CLI.",
  });
const stale = () =>
  new InvocationError({
    message: "State changed. Reload before submitting another action.",
    reason: "stale-state",
  });
const missing = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";

async function readMetadata(file: string) {
  try {
    const stat = await fs.lstat(file);
    // Regular files only: a symlink or device never redirects a read outside the home.
    if (!stat.isFile() || stat.size > FILE_LIMIT) throw unavailable();
    const bytes = await fs.readFile(file);
    if (bytes.length > FILE_LIMIT) throw unavailable();
    return bytes;
  } catch (error) {
    if (missing(error)) return undefined;
    throw unavailable();
  }
}

/**
 * sha256 over the bytes of config.json, repos.json and every workspaces/*.json, by sorted name.
 * Reads home metadata only; never runs Git and never creates the home.
 */
export async function recordedRevision(home: string) {
  const digest = createHash("sha256");
  let total = 0;
  const add = async (name: string) => {
    const bytes = await readMetadata(path.join(home, name));
    digest.update(name).update("\0");
    if (bytes === undefined) {
      digest.update("-\0");
      return;
    }
    total += bytes.length;
    if (total > TOTAL_LIMIT) throw unavailable();
    digest.update(`${bytes.length}\0`).update(bytes).update("\0");
  };
  await add("config.json");
  await add("repos.json");
  const directory = path.join(home, "workspaces");
  let names: string[] = [];
  try {
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory()) throw unavailable();
    names = await fs.readdir(directory);
  } catch (error) {
    if (!missing(error)) throw unavailable();
  }
  names = names.filter((name) => name.endsWith(".json") && !name.startsWith(".")).sort();
  if (names.length > ENTRY_LIMIT) throw unavailable();
  for (const name of names) await add(`workspaces/${name}`);
  return digest.digest("hex");
}

export type RecordedRepository = {
  handle: string;
  id: string;
  remoteUrl: string;
  /** null follows the remote HEAD. */
  baseBranch: string | null;
  tags: string[];
  addedAt: string;
  storeInitialized: boolean;
};
export type RecordedWorkspace =
  | {
      handle: string;
      ticket: string;
      state: "recorded";
      branch: string;
      createdAt: string;
      path: string;
      members: Array<{ id: string; state: "pending" | "active" | "retained"; base: string }>;
    }
  | { handle: string; ticket: string; state: "invalid"; message: string };
export type RecordedView = {
  revision: string;
  observedAt: string;
  state: "ok" | "uninitialized" | "invalid";
  notice?: string;
  repositories: RecordedRepository[];
  workspaces: RecordedWorkspace[];
  settings?: { worktreesRoot: string; extraInstructions: string };
};

/** Manager view of recorded home metadata. Opaque handles live for this manager instance. */
export class RecordedInventory {
  private readonly handles = new Map<string, string>();
  private readonly keys = new Map<string, string>();
  private cached?: Omit<RecordedView, "observedAt">;
  constructor(readonly home: string) {}
  private handle(key: string) {
    let token = this.handles.get(key);
    if (!token) {
      if (this.handles.size >= 16384) throw unavailable();
      token = randomUUID();
      this.handles.set(key, token);
      this.keys.set(token, key);
    }
    return token;
  }
  /** Returns the repository id or ticket an opaque handle names, or undefined. */
  resolve(handle: string, kind: "repo" | "workspace") {
    const key = this.keys.get(handle);
    return key?.startsWith(`${kind}:`) ? key.slice(kind.length + 1) : undefined;
  }
  revision() {
    return Effect.tryPromise({ try: () => recordedRevision(this.home), catch: unavailable });
  }
  /** Inside the home lock: refuses unless recorded metadata still matches `expected`. */
  checkRevision(expected: string) {
    return this.revision().pipe(
      Effect.flatMap((current) => (current === expected ? Effect.void : Effect.fail(stale())))
    );
  }
  read() {
    return Effect.gen({ self: this }, function* () {
      for (let attempt = 0; attempt < 3; attempt++) {
        const before = yield* this.revision();
        const observedAt = new Date().toISOString();
        if (this.cached?.revision === before) return { ...this.cached, observedAt };
        const view = yield* this.decode(before);
        if ((yield* this.revision()) !== before) continue;
        this.cached = view;
        return { ...view, observedAt } satisfies RecordedView;
      }
      return yield* unavailable();
    });
  }
  private decode(revision: string) {
    return Effect.gen({ self: this }, function* () {
      const fs = yield* FileSystem.FileSystem;
      const loaded = yield* loadState(this.home).pipe(Effect.result);
      if (loaded._tag === "Failure")
        return {
          revision,
          state: "invalid" as const,
          notice: loaded.failure.message,
          repositories: [],
          workspaces: [],
        };
      const state = loaded.success;
      const entries = yield* listManifests(this.home).pipe(Effect.mapError(unavailable));
      if (entries.length > ENTRY_LIMIT) return yield* unavailable();
      const repositories: RecordedRepository[] = [];
      for (const repo of state.registry.repositories)
        repositories.push({
          handle: this.handle(`repo:${repo.id}`),
          id: repo.id,
          remoteUrl: repo.remoteUrl,
          baseBranch: repo.baseBranch ?? null,
          tags: [...repo.tags],
          addedAt: repo.addedAt,
          storeInitialized: yield* fs
            .exists(yield* storePath(this.home, repo.id))
            .pipe(Effect.mapError(unavailable)),
        });
      const workspaces: RecordedWorkspace[] = [];
      for (const entry of entries)
        workspaces.push(
          "manifest" in entry
            ? {
                handle: this.handle(`workspace:${entry.ticket}`),
                ticket: entry.ticket,
                state: "recorded",
                branch: entry.manifest.branch,
                createdAt: entry.manifest.createdAt,
                path: yield* workspacePath(entry.manifest),
                members: entry.manifest.members.map((member) => ({
                  id: member.id,
                  state: member.state,
                  base: member.base,
                })),
              }
            : {
                handle: this.handle(`workspace:${entry.ticket}`),
                ticket: entry.ticket,
                state: "invalid",
                message: entry.error.message,
              }
        );
      return {
        revision,
        state:
          state.initialized || entries.length > 0 ? ("ok" as const) : ("uninitialized" as const),
        repositories,
        workspaces,
        settings: {
          worktreesRoot: state.config.worktreesRoot,
          extraInstructions: state.config.extraInstructions,
        },
      };
    });
  }
}

/** Sets extra instruction text for future workspace guidance. An empty string clears it. */
export function setExtraInstructions(text: string) {
  return Effect.gen(function* () {
    yield* validateExtraInstructions(text);
    const home = (yield* loadState()).home;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        yield* acquireHomeLock(home, "guidance set");
        const state = yield* loadState();
        yield* writeConfig(state, { ...state.config, extraInstructions: text });
        return { bytes: Buffer.byteLength(text, "utf8") };
      })
    );
  });
}

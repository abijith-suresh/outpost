import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type { Repository } from "./config.js";
import { git, gitResult, resolveCommit } from "./git.js";
import { asOutpostError, outpostError } from "./outpost-error.js";
import { validateWindowsGitPath } from "./windows-git-path.js";

/**
 * Each registered repository gets one Outpost-owned bare store, created lazily by the first
 * create and shared by every ticket. The store has a single `origin` remote with no fetch
 * refspec: Outpost fetches only the base branches it needs, into refs/remotes/origin/<base>.
 */
export function storePath(home: string, id: string) {
  return Effect.map(Path.Path, (path) => path.join(home, "repos", `${id}.git`));
}

export type StoreState = "absent" | "ready";

/**
 * Proves a store belongs to this registration before any use, in one read of its own config
 * (never global or system values). A key that must be unique fails closed when missing or
 * repeated, so a tampered store is never trusted on one of several values. Never repairs or
 * repoints it.
 */
export function inspectStore(home: string, repo: Pick<Repository, "id" | "remoteUrl">) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const store = yield* storePath(home, repo.id);
    if (!(yield* fs.exists(store))) return "absent" as StoreState;
    const config = yield* gitResult(store, [
      "config",
      "--local",
      "--null",
      "--get-regexp",
      "^(core\\.bare|outpost\\.repository|remote\\.origin\\.url)$",
    ]);
    const values = new Map<string, string[]>();
    for (const entry of config.stdout.split("\0")) {
      const separator = entry.indexOf("\n");
      if (separator === -1) continue;
      const key = entry.slice(0, separator);
      const value = entry.slice(separator + 1).trim();
      values.set(key, [...(values.get(key) ?? []), value]);
    }
    const single = (key: string) => {
      const found = values.get(key);
      return found?.length === 1 ? found[0] : undefined;
    };
    const bare = single("core.bare")?.toLowerCase();
    if (
      config.stdoutTruncated ||
      single("outpost.repository") !== repo.id ||
      (bare !== "true" && bare !== "yes" && bare !== "on" && bare !== "1")
    )
      return yield* Effect.fail(
        outpostError(
          "invalid-state",
          `${store} is not the Outpost store for ${repo.id}. Outpost will not use it.`
        )
      );
    if (single("remote.origin.url") !== repo.remoteUrl)
      return yield* Effect.fail(
        outpostError(
          "repo-exists",
          `${store} is a retained store for a different remote. Outpost will not repoint it.`,
          "Register this remote under another --id, or move the retained store aside after preserving its branches."
        )
      );
    return "ready" as StoreState;
  });
}

/** Creates the store in a temporary directory and renames it into place, so it is never partial. */
export function ensureStore(home: string, repo: Repository) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const store = yield* storePath(home, repo.id);
    if ((yield* inspectStore(home, repo)) === "ready") return store;
    yield* validateWindowsGitPath(store, "gitdir");
    const parent = path.dirname(store);
    yield* fs.makeDirectory(parent, { recursive: true });
    const temporary = path.join(parent, `.${repo.id}.${randomUUID()}.tmp`);
    yield* Effect.gen(function* () {
      yield* git(parent, ["init", "--quiet", "--bare", temporary]);
      yield* git(temporary, ["config", "outpost.repository", repo.id]);
      yield* git(temporary, ["config", "remote.origin.url", repo.remoteUrl]);
      yield* fs.rename(temporary, store);
    }).pipe(Effect.onError(() => fs.remove(temporary, { recursive: true }).pipe(Effect.ignore)));
    return store;
  }).pipe(Effect.mapError(asOutpostError()));
}

/** A file remote becomes the working directory of upload-pack, so it must fit the Windows budget. */
export function validateTransport(remoteUrl: string) {
  return remoteUrl.startsWith("file:")
    ? validateWindowsGitPath(fileURLToPath(remoteUrl), "cwd")
    : Effect.void;
}

/** Asks the remote which branch HEAD names and caches it as refs/remotes/origin/HEAD. */
function fetchRemoteHead(store: string, repo: Repository) {
  return Effect.gen(function* () {
    const result = yield* gitResult(store, ["ls-remote", "--symref", "origin", "HEAD"]);
    if (result.exitCode !== 0)
      return yield* Effect.fail(
        outpostError(
          "fetch-failed",
          `Could not read the default branch of ${repo.id}: ${result.stderr}`
        )
      );
    const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(result.stdout)?.[1];
    if (!branch)
      return yield* Effect.fail(
        outpostError(
          "base-missing",
          `${repo.id} does not advertise a default branch. Pass --base or set one with outpost repo set ${repo.id} --base <branch>.`
        )
      );
    return branch;
  });
}

/** Offline counterpart: the default branch recorded by the last online create, if any. */
function cachedRemoteHead(store: string) {
  return gitResult(store, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]).pipe(
    Effect.map((result) => {
      const ref = result.stdout.trim();
      return result.exitCode === 0 && ref.startsWith("refs/remotes/origin/")
        ? ref.slice("refs/remotes/origin/".length)
        : null;
    })
  );
}

export type BaseSelection = { branch: string; commit: string; fetched: boolean };

/**
 * Read-only offline selection, shared by offline create and its dry run: the requested,
 * configured or last-seen default branch, from refs cached by an earlier online create.
 */
export function cachedBase(home: string, repo: Repository, base: string | undefined) {
  return Effect.gen(function* () {
    const missing = (detail: string) =>
      outpostError(
        "base-missing",
        `${repo.id} has no cached ${detail}. Run create online once, or pass a base fetched earlier.`
      );
    if ((yield* inspectStore(home, repo)) === "absent")
      return yield* Effect.fail(missing("refs yet"));
    const store = yield* storePath(home, repo.id);
    const branch = base ?? repo.baseBranch ?? (yield* cachedRemoteHead(store));
    if (!branch) return yield* Effect.fail(missing("default branch"));
    const commit = yield* resolveCommit(store, `refs/remotes/origin/${branch}`);
    if (!commit) return yield* Effect.fail(missing(`base ${branch}`));
    return { branch, commit, fetched: false } satisfies BaseSelection;
  });
}

/**
 * Resolves the base branch and commit for a new ticket branch. Online, this always fetches
 * the latest base and fails rather than falling back to the cache. Offline uses only the
 * cache and fails on a miss.
 */
export function selectBase(
  home: string,
  repo: Repository,
  options: { base: string | undefined; offline: boolean }
) {
  return Effect.gen(function* () {
    if (options.offline) return yield* cachedBase(home, repo, options.base);
    const store = yield* ensureStore(home, repo);
    yield* validateTransport(repo.remoteUrl);
    const followHead = options.base === undefined && repo.baseBranch === undefined;
    const branch = options.base ?? repo.baseBranch ?? (yield* fetchRemoteHead(store, repo));
    const commit = yield* fetchBranch(store, repo, branch);
    if (followHead)
      yield* git(store, [
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        `refs/remotes/origin/${branch}`,
      ]);
    return { branch, commit, fetched: true } satisfies BaseSelection;
  });
}

/** Fetches exactly one branch into its remote-tracking ref and returns the fetched commit. */
export function fetchBranch(store: string, repo: Pick<Repository, "id">, branch: string) {
  return Effect.gen(function* () {
    const result = yield* gitResult(store, [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-write-fetch-head",
      "--no-recurse-submodules",
      "origin",
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    ]);
    if (result.exitCode !== 0) {
      // Classify by exit status, not message text: 2 means the remote lacks the branch.
      const probe = yield* gitResult(store, [
        "ls-remote",
        "--exit-code",
        "origin",
        `refs/heads/${branch}`,
      ]);
      return yield* Effect.fail(
        probe.exitCode === 2
          ? outpostError(
              "base-missing",
              `Branch ${branch} does not exist on the remote of ${repo.id}.`
            )
          : outpostError(
              "fetch-failed",
              `Fetching ${branch} for ${repo.id} failed: ${result.stderr}`
            )
      );
    }
    const commit = yield* resolveCommit(store, `refs/remotes/origin/${branch}`);
    if (!commit)
      return yield* Effect.fail(
        outpostError("fetch-failed", `Fetching ${branch} for ${repo.id} recorded no commit.`)
      );
    return commit;
  });
}

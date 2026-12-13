import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import {
  findRepository,
  loadState,
  matchesTags,
  type Repository,
  type State,
  validateRepositoryId,
  validateTag,
  writeRegistry,
} from "../config.js";
import { gitResult } from "../git.js";
import { acquireHomeLock } from "../mutation-lock.js";
import { isBranchName } from "../names.js";
import { outpostError } from "../outpost-error.js";
import { canonicalRemote, discoverCloneRemote, parseRemoteUrl } from "../remote-url.js";
import { inspectStore, storePath } from "../repository-store.js";
import { listManifests } from "../workspace-manifest.js";
import { invocationCwd } from "./context.js";

/** Validates a branch name the way Git does, without needing a repository. */
export function validateBranchName(name: string, label = "Branch") {
  return Effect.gen(function* () {
    const cwd = yield* invocationCwd;
    const result = yield* gitResult(cwd, ["check-ref-format", `refs/heads/${name}`]);
    if (!isBranchName(name) || result.exitCode !== 0)
      return yield* Effect.fail(
        outpostError(
          "invalid-arguments",
          `${label} ${JSON.stringify(name)} is not a valid Git branch name.`
        )
      );
  });
}

function validateTags(tags: readonly string[]) {
  return Effect.gen(function* () {
    for (const tag of tags) yield* validateTag(tag);
    if (new Set(tags).size !== tags.length)
      return yield* Effect.fail(outpostError("invalid-arguments", "Tags must not repeat."));
  });
}

function describeRepository(state: State, repo: Repository) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* storePath(state.home, repo.id);
    return { ...repo, store: { path, initialized: yield* fs.exists(path) } };
  });
}

export type AddRepositoryRequest = {
  source: string;
  id?: string;
  remote?: string;
  base?: string;
  tags: readonly string[];
  dryRun: boolean;
};

/** Registration records identity only: it never clones, fetches or depends on a source clone. */
export function addRepository(request: AddRepositoryRequest) {
  return Effect.gen(function* () {
    const url = yield* parseRemoteUrl(request.source);
    if (url && request.remote !== undefined)
      return yield* Effect.fail(
        outpostError(
          "invalid-arguments",
          "--remote applies only when registering from a clone path."
        )
      );
    const discovered = url ? undefined : yield* discoverCloneRemote(request.source, request.remote);
    const remote = yield* canonicalRemote(url ?? (discovered as NonNullable<typeof discovered>));
    const id = request.id ?? remote.name.toLowerCase();
    yield* validateRepositoryId(id).pipe(
      Effect.mapError((error) =>
        request.id === undefined
          ? outpostError("invalid-arguments", `${error.message} Pass --id to choose one.`)
          : error
      )
    );
    if (request.base !== undefined) yield* validateBranchName(request.base, "Base branch");
    yield* validateTags(request.tags);
    const source = discovered
      ? { kind: "clone" as const, remote: discovered.remote }
      : { kind: "url" as const };

    const register = Effect.gen(function* () {
      const state = yield* loadState();
      const keyOf = (candidate: Repository) =>
        parseRemoteUrl(candidate.remoteUrl).pipe(
          Effect.flatMap((parsed) => (parsed ? canonicalRemote(parsed) : Effect.succeed(parsed))),
          Effect.map((parsed) => parsed?.key)
        );
      for (const existing of state.registry.repositories) {
        const sameRemote = (yield* keyOf(existing)) === remote.key;
        if (existing.id === id && sameRemote) {
          const unchanged =
            (request.base === undefined || request.base === existing.baseBranch) &&
            request.tags.every((tag) => existing.tags.includes(tag));
          if (!unchanged)
            return yield* Effect.fail(
              outpostError(
                "repo-exists",
                `${id} is already registered for this remote. Change its settings with outpost repo set ${id}.`
              )
            );
          return {
            action: "already-registered" as const,
            source,
            repository: yield* describeRepository(state, existing),
          };
        }
        if (existing.id === id)
          return yield* Effect.fail(
            outpostError(
              "repo-exists",
              `Repository id ${id} is already registered for a different remote.`
            )
          );
        if (sameRemote)
          return yield* Effect.fail(
            outpostError("repo-exists", `This remote is already registered as ${existing.id}.`)
          );
      }
      const record: Repository = {
        id,
        remoteUrl: remote.url,
        ...(request.base !== undefined ? { baseBranch: request.base } : {}),
        tags: [...request.tags],
        addedAt: new Date().toISOString(),
      };
      // A store retained by an earlier registration is reused only for the same remote.
      yield* inspectStore(state.home, record);
      if (!request.dryRun)
        yield* writeRegistry(state, {
          ...state.registry,
          repositories: [...state.registry.repositories, record],
        });
      return {
        action: "registered" as const,
        source,
        repository: yield* describeRepository(state, record),
      };
    });
    const home = (yield* loadState()).home;
    const result = request.dryRun
      ? yield* register
      : yield* Effect.scoped(acquireHomeLock(home, "repo add").pipe(Effect.andThen(register)));
    return { ...result, dryRun: request.dryRun };
  });
}

export function listRepositories(tags: readonly string[]) {
  return Effect.gen(function* () {
    yield* validateTags(tags);
    const state = yield* loadState();
    return {
      repositories: yield* Effect.forEach(
        state.registry.repositories.filter((repo) => matchesTags(repo, tags)),
        (repo) => describeRepository(state, repo)
      ),
    };
  });
}

export type SetRepositoryRequest = {
  id: string;
  base?: string;
  clearBase: boolean;
  addTags: readonly string[];
  removeTags: readonly string[];
};

/** Changes defaults for future workspaces only. Existing workspaces keep their recorded bases. */
export function setRepository(request: SetRepositoryRequest) {
  return Effect.gen(function* () {
    if (request.base !== undefined && request.clearBase)
      return yield* Effect.fail(
        outpostError("invalid-arguments", "Pass either --base or --clear-base.")
      );
    if (
      request.base === undefined &&
      !request.clearBase &&
      request.addTags.length + request.removeTags.length === 0
    )
      return yield* Effect.fail(outpostError("invalid-arguments", "Nothing to change."));
    if (request.base !== undefined) yield* validateBranchName(request.base, "Base branch");
    yield* validateTags([...request.addTags, ...request.removeTags]);
    const home = (yield* loadState()).home;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        yield* acquireHomeLock(home, "repo set");
        const state = yield* loadState();
        const current = yield* findRepository(state, request.id);
        const { baseBranch: _previous, ...rest } = current;
        const baseBranch = request.clearBase ? undefined : (request.base ?? current.baseBranch);
        const updated: Repository = {
          ...rest,
          ...(baseBranch !== undefined ? { baseBranch } : {}),
          tags: [
            ...current.tags.filter((tag) => !request.removeTags.includes(tag)),
            ...request.addTags.filter(
              (tag) => !current.tags.includes(tag) && !request.removeTags.includes(tag)
            ),
          ],
        };
        yield* writeRegistry(state, {
          ...state.registry,
          repositories: state.registry.repositories.map((repo) =>
            repo.id === request.id ? updated : repo
          ),
        });
        return { repository: yield* describeRepository(state, updated) };
      })
    );
  });
}

/** Unregistering keeps the store, its branches and objects. Re-adding the same remote reuses it. */
export function removeRepository(id: string, dryRun: boolean) {
  return Effect.gen(function* () {
    const check = Effect.gen(function* () {
      const state = yield* loadState();
      const repo = yield* findRepository(state, id);
      const entries = yield* listManifests(state.home);
      const unreadable = entries.filter((entry) => "error" in entry).map((entry) => entry.ticket);
      if (unreadable.length > 0)
        return yield* Effect.fail(
          outpostError(
            "repo-in-use",
            `Workspaces ${unreadable.join(", ")} could not be inspected, so ${id} may still be in use.`
          )
        );
      const users = entries
        .filter((entry) => "manifest" in entry && entry.manifest.members.some((m) => m.id === id))
        .map((entry) => entry.ticket);
      if (users.length > 0)
        return yield* Effect.fail(
          outpostError("repo-in-use", `${id} is used by workspaces ${users.join(", ")}.`)
        );
      return { state, repo };
    });
    const run = Effect.gen(function* () {
      const { state, repo } = yield* check;
      if (!dryRun)
        yield* writeRegistry(state, {
          ...state.registry,
          repositories: state.registry.repositories.filter((candidate) => candidate.id !== id),
        });
      return { repository: yield* describeRepository(state, repo), dryRun };
    });
    if (dryRun) return yield* run;
    const home = (yield* loadState()).home;
    return yield* Effect.scoped(acquireHomeLock(home, "repo remove").pipe(Effect.andThen(run)));
  });
}

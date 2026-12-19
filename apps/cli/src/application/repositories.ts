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
import { acquireHomeLock } from "../mutation-lock.js";
import { isBranchName } from "../names.js";
import { asOutpostError, outpostError } from "../outpost-error.js";
import type { Data, Input } from "../protocol.js";
import { listRemoteBranches, verifyRemoteBranch } from "../remote-branches.js";
import { canonicalRemote, discoverCloneRemote, parseRemoteUrl } from "../remote-url.js";
import { inspectStore, storePath } from "../repository-store.js";
import { listManifests } from "../workspace-manifest.js";

export function validateBranchName(name: string, label = "Branch") {
  return isBranchName(name)
    ? Effect.void
    : Effect.fail(
        outpostError(
          "invalid-arguments",
          `${label} ${JSON.stringify(name)} is not a valid Git branch name.`
        )
      );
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
    return {
      ...repo,
      store: { path, initialized: yield* fs.exists(path).pipe(Effect.mapError(asOutpostError())) },
    };
  });
}

/** Resolves a URL or clone path to the credential-free remote Outpost would register. */
function resolveRemote(source: string, remoteName: string | undefined) {
  return Effect.gen(function* () {
    const url = yield* parseRemoteUrl(source);
    if (url && remoteName !== undefined)
      return yield* Effect.fail(
        outpostError(
          "invalid-arguments",
          "--remote applies only when registering from a clone path."
        )
      );
    if (url) return { remote: yield* canonicalRemote(url), source: { kind: "url" as const } };
    const clone = yield* discoverCloneRemote(source, remoteName);
    return {
      remote: yield* canonicalRemote(clone),
      source: { kind: "clone" as const, remote: clone.remote },
    };
  });
}

const remoteLabel = (id: string) => `the remote of ${id}`;

/**
 * Registration records identity and settings. It never clones or fetches. An explicit base
 * that would be saved is first proven to be a live branch on the remote, outside the home lock;
 * dry runs skip that check and never contact the remote.
 */
export function addRepository(request: Input<"repo add">) {
  return Effect.gen(function* () {
    const { remote, source } = yield* resolveRemote(request.source, request.remote);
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

    const plan = (state: State) =>
      Effect.gen(function* () {
        for (const existing of state.registry.repositories) {
          const url = yield* parseRemoteUrl(existing.remoteUrl);
          const sameRemote = url && (yield* canonicalRemote(url)).key === remote.key;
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
            return { action: "already-registered" as const, record: existing };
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
        return { action: "registered" as const, record };
      });
    let state = yield* loadState();
    let planned = yield* plan(state);
    if (!request.dryRun) {
      const verified = planned.action === "registered";
      if (verified && request.base !== undefined)
        yield* verifyRemoteBranch(remote.url, request.base, remoteLabel(id));
      yield* acquireHomeLock(state.home, "repo add");
      state = yield* loadState();
      planned = yield* plan(state);
      if (planned.action === "registered") {
        // A concurrent unregister can turn a no-op into a new registration.
        if (!verified && request.base !== undefined)
          yield* verifyRemoteBranch(remote.url, request.base, remoteLabel(id));
        yield* writeRegistry(state, {
          ...state.registry,
          repositories: [...state.registry.repositories, planned.record],
        });
      }
    }
    return {
      action: planned.action,
      source,
      repository: yield* describeRepository(state, planned.record),
      dryRun: request.dryRun,
    } satisfies Data<"repo add">;
  }).pipe(Effect.scoped);
}

export function listRepositories({ tags }: Input<"repo list">) {
  return Effect.gen(function* () {
    yield* validateTags(tags);
    const state = yield* loadState();
    return {
      repositories: yield* Effect.forEach(
        state.registry.repositories.filter((repo) => matchesTags(repo, tags)),
        (repo) => describeRepository(state, repo),
        { concurrency: 4 }
      ),
    } satisfies Data<"repo list">;
  });
}

export function setRepository({ id, base, addTags, removeTags }: Input<"repo set">) {
  return Effect.gen(function* () {
    if (base === undefined && addTags.length + removeTags.length === 0)
      return yield* Effect.fail(outpostError("invalid-arguments", "Nothing to change."));
    if (typeof base === "string") yield* validateBranchName(base, "Base branch");
    yield* validateTags([...addTags, ...removeTags]);

    const before = yield* loadState();
    const previous = yield* findRepository(before, id);
    const verified = typeof base === "string" && base !== previous.baseBranch;
    if (verified) yield* verifyRemoteBranch(previous.remoteUrl, base, remoteLabel(id));

    yield* acquireHomeLock(before.home, "repo set");
    const state = yield* loadState();
    const current = yield* findRepository(state, id);
    // An id may have been re-registered while we contacted the remote.
    if (
      typeof base === "string" &&
      base !== current.baseBranch &&
      (!verified || previous.remoteUrl !== current.remoteUrl)
    )
      yield* verifyRemoteBranch(current.remoteUrl, base, remoteLabel(id));

    const { baseBranch: previousBase, ...rest } = current;
    const baseBranch = base === undefined ? previousBase : base;
    const updated: Repository = {
      ...rest,
      ...(baseBranch ? { baseBranch } : {}),
      tags: [...new Set([...current.tags, ...addTags])].filter((tag) => !removeTags.includes(tag)),
    };
    yield* writeRegistry(state, {
      ...state.registry,
      repositories: state.registry.repositories.map((repo) => (repo.id === id ? updated : repo)),
    });
    return { repository: yield* describeRepository(state, updated) } satisfies Data<"repo set">;
  }).pipe(Effect.scoped);
}

export function repositoryBranches(input: Input<"repo branches">) {
  return Effect.gen(function* () {
    if ("id" in input) {
      const repo = yield* findRepository(yield* loadState(), input.id);
      return yield* listRemoteBranches(repo.remoteUrl, remoteLabel(repo.id));
    }
    const { remote } = yield* resolveRemote(input.source, input.remote);
    return yield* listRemoteBranches(remote.url);
  });
}

export function removeRepository({ id, dryRun }: Input<"repo remove">) {
  return Effect.gen(function* () {
    let state = yield* loadState();
    if (!dryRun) {
      yield* acquireHomeLock(state.home, "repo remove");
      state = yield* loadState();
    }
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
    if (!dryRun)
      yield* writeRegistry(state, {
        ...state.registry,
        repositories: state.registry.repositories.filter((candidate) => candidate.id !== id),
      });
    return {
      repository: yield* describeRepository(state, repo),
      dryRun,
    } satisfies Data<"repo remove">;
  }).pipe(Effect.scoped);
}

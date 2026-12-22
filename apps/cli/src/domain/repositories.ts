import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { Data, Input } from "../protocol.js";
import {
  findRepository,
  loadForMutation,
  loadState,
  matchesTags,
  REPOSITORY_ID_RULE,
  type Repository,
  type State,
  validateRepositoryId,
  validateTag,
  writeRegistry,
} from "./config.js";
import { acquireHomeLock } from "./mutation-lock.js";
import { isBranchName } from "./names.js";
import { asOutpostError, outpostError } from "./outpost-error.js";
import { checkRemote, listRemoteBranches } from "./remote-branches.js";
import { canonicalRemote, discoverCloneRemote, parseRemoteUrl } from "./remote-url.js";
import { inspectStore, storePath } from "./repository-store.js";
import { listManifests } from "./workspace-manifest.js";

export function validateBranchName(name: string, label = "Branch") {
  return isBranchName(name)
    ? Effect.void
    : Effect.fail(
        outpostError(
          "invalid-arguments",
          `${label} ${JSON.stringify(name)} isn't a valid Git branch name.`,
          "Check the branch name."
        )
      );
}

function validateTags(tags: readonly string[]) {
  return Effect.gen(function* () {
    for (const tag of tags) yield* validateTag(tag);
    if (new Set(tags).size !== tags.length)
      return yield* Effect.fail(
        outpostError("invalid-arguments", "A tag was given more than once.", "Give each tag once.")
      );
  });
}

function describeRepository(state: State, repo: Repository) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = storePath(state.home, repo.id);
    return {
      ...repo,
      store: { path, initialized: yield* fs.exists(path).pipe(Effect.mapError(asOutpostError())) },
    };
  });
}

function resolveRemote(source: string, remoteName: string | undefined) {
  return Effect.gen(function* () {
    const url = yield* parseRemoteUrl(source);
    if (url && remoteName !== undefined)
      return yield* Effect.fail(
        outpostError(
          "invalid-arguments",
          "--remote only works with a clone path.",
          "Leave out --remote, or pass a clone path."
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

export function addRepository(request: Input<"repo add">) {
  return Effect.gen(function* () {
    const { remote, source } = yield* resolveRemote(request.source, request.remote);
    const id = request.id ?? remote.name.toLowerCase();
    yield* validateRepositoryId(id).pipe(
      Effect.mapError((error) =>
        request.id === undefined
          ? outpostError(
              "invalid-arguments",
              `The name from the URL, ${JSON.stringify(id)}, isn't a valid repository ID.`,
              `Pass --id. ${REPOSITORY_ID_RULE}`
            )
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
                  `${id} is already added.`,
                  `Change it with outpost repo set ${id}.`
                )
              );
            return { action: "already-registered" as const, record: existing };
          }
          if (existing.id === id)
            return yield* Effect.fail(
              outpostError(
                "repo-exists",
                `The ID ${id} is already used by another repository.`,
                "Pass a different --id."
              )
            );
          if (sameRemote)
            return yield* Effect.fail(
              outpostError(
                "repo-exists",
                `This URL is already added as ${existing.id}.`,
                `Use ${existing.id}, or change it with outpost repo set ${existing.id}.`
              )
            );
        }
        const record: Repository = {
          id,
          remoteUrl: remote.url,
          ...(request.base !== undefined ? { baseBranch: request.base } : {}),
          tags: [...request.tags],
          addedAt: new Date().toISOString(),
        };
        // A local copy kept from an earlier registration is reused only for the same remote.
        yield* inspectStore(state.home, record);
        return { action: "registered" as const, record };
      });
    // Once, before saving: the remote answers, has the base, and names its default branch.
    const check = checkRemote(remote.url, remoteLabel(id), request.base).pipe(
      Effect.mapError((error) =>
        error.reason === "fetch-failed"
          ? outpostError(
              "fetch-failed",
              error.message,
              "Check the URL, network and access, then retry. Pass --offline to add it without checking."
            )
          : error
      )
    );
    let state = yield* loadState();
    let planned = yield* plan(state);
    if (!request.dryRun) {
      let checked: { head?: string } | undefined;
      if (planned.action === "registered" && !request.offline) checked = yield* check;
      yield* acquireHomeLock(state.home, "repo add");
      state = yield* loadState();
      planned = yield* plan(state);
      if (planned.action === "registered") {
        // A concurrent removal can turn a no-op into a new registration.
        if (!checked && !request.offline) checked = yield* check;
        if (checked?.head) planned.record = { ...planned.record, defaultBranch: checked.head };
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
      return yield* Effect.fail(
        outpostError(
          "invalid-arguments",
          "Nothing to change.",
          "Pass --base, --clear-base, --add-tag or --remove-tag."
        )
      );
    if (typeof base === "string") yield* validateBranchName(base, "Base branch");
    yield* validateTags([...addTags, ...removeTags]);

    const before = yield* loadState();
    const previous = yield* findRepository(before, id);
    const verified = typeof base === "string" && base !== previous.baseBranch;
    let head: string | undefined;
    if (verified) ({ head } = yield* checkRemote(previous.remoteUrl, remoteLabel(id), base));

    yield* acquireHomeLock(before.home, "repo set");
    const state = yield* loadState();
    const current = yield* findRepository(state, id);
    // An id may have been re-added while we contacted the remote.
    if (
      typeof base === "string" &&
      base !== current.baseBranch &&
      (!verified || previous.remoteUrl !== current.remoteUrl)
    )
      ({ head } = yield* checkRemote(current.remoteUrl, remoteLabel(id), base));

    const { baseBranch: previousBase, defaultBranch: previousDefault, ...rest } = current;
    const baseBranch = base === undefined ? previousBase : base;
    const defaultBranch = head ?? previousDefault;
    const updated: Repository = {
      ...rest,
      ...(baseBranch ? { baseBranch } : {}),
      ...(defaultBranch ? { defaultBranch } : {}),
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
    const state = yield* loadForMutation("repo remove", dryRun);
    const repo = yield* findRepository(state, id);
    const entries = yield* listManifests(state.home);
    const unreadable = entries.filter((entry) => "error" in entry).map((entry) => entry.ticket);
    if (unreadable.length > 0)
      return yield* Effect.fail(
        outpostError(
          "repo-in-use",
          `Can't read workspaces ${unreadable.join(", ")}, so ${id} may still be in use.`,
          "Run outpost doctor."
        )
      );
    // A workspace whose only trace is a kept branch still uses the repository.
    const users = entries.flatMap((entry) => {
      const member =
        "manifest" in entry ? entry.manifest.members.find((m) => m.id === id) : undefined;
      return member ? [{ ticket: entry.ticket, kept: member.state === "retained" }] : [];
    });
    if (users.length > 0)
      return yield* Effect.fail(
        outpostError(
          "repo-in-use",
          `${id} is used by ${users.map((u) => (u.kept ? `${u.ticket} (branch kept)` : u.ticket)).join(", ")}.`,
          `Remove ${users.length === 1 ? "it" : "them"} first, starting with outpost remove ${users[0].ticket}.`
        )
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

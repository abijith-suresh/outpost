import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { Data, Input, Selection } from "../protocol.js";
import {
  findRepository,
  loadForMutation,
  matchesTags,
  type State,
  saveDefaultBranches,
} from "./config.js";
import { deleteBranchAt, git, gitResult, hasChanges, inStore, readRefTip } from "./git.js";
import { isBranchName } from "./names.js";
import { asOutpostError, outpostError } from "./outpost-error.js";
import { validateWorktreeGuidancePath } from "./path-safety.js";
import { validateBranchName } from "./repositories.js";
import { inspectStore, selectBase, storePath, validateTransport } from "./repository-store.js";
import { removeEmptyDirectory } from "./store.js";
import { validateWindowsWorktreePlan } from "./windows-git-path.js";
import { renderAgentsMarkdown, writeAgents } from "./workspace-agents.js";
import {
  deleteManifest,
  listTickets,
  MANIFEST_VERSION,
  type Manifest,
  type Member,
  memberPath,
  validateTicket,
  workspacePath,
  writeManifest,
} from "./workspace-manifest.js";
import { inspectMember, isEmptyPending } from "./workspace-status.js";

export function workspaceBranch({ ticket, branch, type, base }: Selection) {
  return Effect.gen(function* () {
    yield* validateTicket(ticket);
    if (branch !== undefined && type !== undefined)
      return yield* Effect.fail(
        outpostError(
          "invalid-arguments",
          "Use --type or --branch, not both.",
          "Pass only one of them."
        )
      );
    const name = branch ?? `${type ?? "feat"}/${ticket}`;
    if (branch === undefined && type !== undefined && !isBranchName(name))
      return yield* Effect.fail(
        outpostError(
          "invalid-arguments",
          `--type ${JSON.stringify(type)} makes an invalid branch name, ${JSON.stringify(name)}.`,
          "Use a prefix without spaces, like fix."
        )
      );
    yield* validateBranchName(name);
    if (base !== undefined) yield* validateBranchName(base, "Base branch");
    return name;
  });
}

export function selectRepositories(state: State, { repos, tags }: Selection) {
  return Effect.gen(function* () {
    if (!repos.length && !tags.length)
      return yield* Effect.fail(
        outpostError(
          "invalid-arguments",
          "Select at least one repository or tag.",
          "Run outpost repo list to see repositories and tags."
        )
      );
    const candidates = repos.length
      ? yield* Effect.forEach(new Set(repos), (id) => findRepository(state, id))
      : state.registry.repositories;
    const selected = candidates.filter((repo) => matchesTags(repo, tags));
    if (!selected.length)
      return yield* Effect.fail(
        outpostError(
          "invalid-arguments",
          `No ${repos.length ? "selected " : ""}repository has ${tags.length === 1 ? `the tag ${tags[0]}` : `every tag: ${tags.join(", ")}`}.`,
          "Run outpost repo list to see tags."
        )
      );
    return selected;
  });
}

function requireBranchAbsent(store: string, id: string, branch: string) {
  return Effect.gen(function* () {
    const commit = yield* readRefTip(store, `refs/heads/${branch}`);
    if (commit !== null)
      return yield* Effect.fail(
        outpostError("branch-exists", `${id} already has a branch ${branch}.`)
      );
  });
}

export function createWorkspace(input: Input<"create">) {
  return Effect.gen(function* () {
    const { ticket, dryRun, offline } = input;
    const branch = yield* workspaceBranch(input);
    const fs = yield* FileSystem.FileSystem;
    const state = yield* loadForMutation("create", dryRun);
    const { home, config } = state;
    const repos = yield* selectRepositories(state, input);
    const bases = new Map(Object.entries(input.bases ?? {}));
    for (const [id, base] of bases) {
      if (!repos.some((repo) => repo.id === id))
        return yield* Effect.fail(
          outpostError(
            "invalid-arguments",
            `A base is given for ${id}, which is not selected.`,
            "Select it, or drop its base."
          )
        );
      yield* validateBranchName(base, "Base branch");
    }
    const baseOf = (id: string) => bases.get(id) ?? input.base;
    const existing = (yield* listTickets(home)).find(
      (name) => name.toLowerCase() === ticket.toLowerCase()
    );
    if (existing)
      return yield* Effect.fail(
        outpostError(
          "workspace-exists",
          `${existing} already has a workspace.`,
          `Run outpost status ${existing} to continue it, or choose another ticket.`
        )
      );
    const location = { root: config.worktreesRoot, ticket };
    const folder = workspacePath(location);
    if (yield* fs.exists(folder))
      return yield* Effect.fail(
        outpostError(
          "workspace-exists",
          `${folder} already exists and isn't an Outpost workspace.`,
          "Choose another ticket, or move that folder."
        )
      );

    // Finish every local check before the first fetch or store initialization.
    const plans = yield* Effect.forEach(
      repos,
      (repo) =>
        Effect.gen(function* () {
          const store = storePath(home, repo.id);
          const path = memberPath(location, repo.id);
          yield* validateWorktreeGuidancePath(folder, path);
          yield* validateWindowsWorktreePlan(store, path);
          if (!offline) yield* validateTransport(repo.remoteUrl);
          if ((yield* inspectStore(home, repo)) === "ready")
            yield* requireBranchAbsent(store, repo.id, branch);
          return { repo, store, path };
        }),
      { concurrency: 4 }
    );

    const result = { ticket, path: folder, branch, dryRun, offline };
    if (dryRun && !offline)
      return {
        ...result,
        members: plans.map(({ repo, path }) => ({
          id: repo.id,
          path,
          branch,
          base: baseOf(repo.id) ?? repo.baseBranch ?? repo.defaultBranch ?? null,
          baseCommit: null,
          fetched: false,
        })),
      } satisfies Data<"create">;

    const heads = new Map<string, string>();
    const members = yield* Effect.forEach(
      plans,
      ({ repo, path }) =>
        Effect.gen(function* () {
          const base = yield* selectBase(home, repo, { base: baseOf(repo.id), offline });
          if (base.head) heads.set(repo.id, base.head);
          return {
            id: repo.id,
            path,
            branch,
            base: base.branch,
            baseCommit: base.commit,
            fetched: base.fetched,
          };
        }),
      { concurrency: 4 }
    );
    if (dryRun) return { ...result, members } satisfies Data<"create">;
    yield* saveDefaultBranches(state, heads);

    // Includes newly initialized stores and branches that appeared during fetch.
    yield* Effect.forEach(plans, ({ repo, store }) => requireBranchAbsent(store, repo.id, branch), {
      concurrency: 4,
      discard: true,
    });
    const recorded: Member[] = members.map(({ id, base, baseCommit }, i) => ({
      id,
      remoteUrl: plans[i].repo.remoteUrl,
      base,
      baseCommit,
      state: "pending",
    }));
    const manifest: Manifest = {
      version: MANIFEST_VERSION,
      ...location,
      branch,
      createdAt: new Date().toISOString(),
      members: recorded,
    };
    yield* fs.makeDirectory(location.root, { recursive: true });
    yield* fs
      .makeDirectory(folder)
      .pipe(
        Effect.mapError(() =>
          outpostError(
            "workspace-exists",
            `${folder} appeared while creating the workspace, so Outpost won't use it.`,
            "Choose another ticket, or move that folder."
          )
        )
      );
    yield* writeManifest(home, manifest).pipe(Effect.onError(() => removeEmptyDirectory(folder)));
    yield* Effect.gen(function* () {
      for (const [i, { store, path }] of plans.entries()) {
        const member = recorded[i];
        // Rollback needs to know which checkouts Git actually finished.
        yield* Effect.uninterruptible(
          Effect.gen(function* () {
            yield* git(store, [
              ...inStore,
              "worktree",
              "add",
              "--quiet",
              "--no-track",
              "-b",
              branch,
              path,
              member.baseCommit,
            ]);
            recorded[i] = { ...member, state: "active" };
            yield* writeManifest(home, manifest);
          })
        );
      }
      // The exclusive write is last. If it fails, the file is not ours to remove.
      yield* writeAgents(folder, renderAgentsMarkdown(manifest, config.guidance));
    }).pipe(Effect.onError(() => rollback(state, manifest, folder).pipe(Effect.ignore)));
    return { ...result, members } satisfies Data<"create">;
  }).pipe(Effect.scoped, Effect.mapError(asOutpostError()));
}

/** Only in-memory active members were confirmed by this create. Uncertain work stays recorded. */
function rollback(state: State, manifest: Manifest, folder: string) {
  return Effect.gen(function* () {
    const remaining: Member[] = [];
    for (const member of [...manifest.members].reverse()) {
      const current = yield* inspectMember(state, manifest, member);
      if (member.state === "pending") {
        if (!isEmptyPending(current)) remaining.unshift(member);
        continue;
      }
      if (
        current.blockers.length ||
        current.locked ||
        current.nested ||
        !current.changes ||
        hasChanges(current.changes) ||
        current.head !== member.baseCommit
      ) {
        remaining.unshift(member);
        continue;
      }
      const { exitCode } = yield* gitResult(current.store, [
        ...inStore,
        "worktree",
        "remove",
        current.path,
      ]);
      if (exitCode !== 0) remaining.unshift(member);
      else if (
        (yield* deleteBranchAt(current.store, manifest.branch, member.baseCommit)) !== "deleted"
      )
        remaining.unshift({ ...member, state: "retained" });
    }
    if (remaining.length) yield* writeManifest(state.home, { ...manifest, members: remaining });
    else {
      yield* deleteManifest(state.home, manifest.ticket);
      yield* removeEmptyDirectory(folder);
    }
  });
}

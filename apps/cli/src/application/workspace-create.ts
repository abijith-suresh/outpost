import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { loadState, matchesTags, type Repository, type State } from "../config.js";
import {
  deleteBranchAt,
  git,
  gitResult,
  hasChanges,
  readWorktreeStatus,
  resolveCommit,
} from "../git.js";
import { acquireHomeLock } from "../mutation-lock.js";
import { asOutpostError, outpostError } from "../outpost-error.js";
import { validateWorktreeGuidancePath } from "../path-safety.js";
import { cachedBase, inspectStore, selectBase, storePath } from "../repository-store.js";
import { removeEmptyDirectory } from "../store.js";
import { validateWindowsWorktreePlan } from "../windows-git-path.js";
import {
  agentsPath,
  inspectAgents,
  renderAgentsMarkdown,
  writeAgents,
} from "../workspace-agents.js";
import {
  listManifests,
  MANIFEST_VERSION,
  type Manifest,
  type Member,
  manifestPath,
  memberPath,
  validateTicket,
  workspacePath,
  writeManifest,
} from "../workspace-manifest.js";
import { validateBranchName } from "./repositories.js";

export type CreateRequest = {
  ticket: string;
  repos: readonly string[];
  tags: readonly string[];
  type?: string;
  branch?: string;
  base?: string;
  offline: boolean;
  dryRun: boolean;
};

export type CreatedMember = {
  id: string;
  path: string;
  branch: string;
  base: string;
  baseCommit: string | null;
  fetched: boolean;
};

export type CreateResult = {
  ticket: string;
  path: string;
  branch: string;
  dryRun: boolean;
  offline: boolean;
  members: CreatedMember[];
};

function selectRepositories(state: State, request: CreateRequest) {
  return Effect.gen(function* () {
    const ids = [...new Set(request.repos)];
    for (const id of ids)
      if (!state.registry.repositories.some((repo) => repo.id === id))
        return yield* Effect.fail(
          outpostError("repo-missing", `Repository ${id} is not registered.`)
        );
    const candidates =
      ids.length > 0
        ? ids.map((id) => state.registry.repositories.find((repo) => repo.id === id) as Repository)
        : state.registry.repositories;
    const selected = candidates.filter((repo) => matchesTags(repo, request.tags));
    if (selected.length === 0)
      return yield* Effect.fail(
        outpostError("invalid-arguments", "No registered repository matches the selection.")
      );
    return selected;
  });
}

/** Everything that can be checked without the network or mutation. Repeated under the lock. */
function preflight(state: State, request: CreateRequest, branch: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const repos = yield* selectRepositories(state, request);
    const entries = yield* listManifests(state.home);
    const existing = entries.find(
      (entry) => entry.ticket.toLowerCase() === request.ticket.toLowerCase()
    );
    if (existing)
      return yield* Effect.fail(
        outpostError(
          "workspace-exists",
          `Ticket ${existing.ticket} already has a workspace. Run outpost status ${existing.ticket}.`
        )
      );
    const location = { root: state.config.worktreesRoot, ticket: request.ticket };
    const folder = yield* workspacePath(location);
    if (yield* fs.exists(folder))
      return yield* Effect.fail(
        outpostError(
          "workspace-exists",
          `${folder} already exists and is not an Outpost workspace. Outpost will not adopt or replace it.`
        )
      );
    const plans = yield* Effect.forEach(repos, (repo) =>
      Effect.gen(function* () {
        const store = yield* storePath(state.home, repo.id);
        const path = yield* memberPath(location, repo.id);
        yield* validateWorktreeGuidancePath(folder, path);
        yield* validateWindowsWorktreePlan(store, path);
        if ((yield* inspectStore(state.home, repo)) === "ready")
          yield* requireBranchAbsent(store, repo, branch);
        return { repo, store, path };
      })
    );
    return { repos, plans, folder };
  });
}

function requireBranchAbsent(store: string, repo: Repository, branch: string) {
  return resolveCommit(store, `refs/heads/${branch}`).pipe(
    Effect.flatMap((commit) =>
      commit === null
        ? Effect.void
        : Effect.fail(
            outpostError(
              "branch-exists",
              `${repo.id} already has a local branch ${branch} (${commit}) in ${store}.`
            )
          )
    )
  );
}

/**
 * Creates one ticket branch and worktree per repository. All checks and fetches finish before
 * the first worktree. The manifest is written first with pending members, so an interrupted
 * create leaves a record; a pending member is never adopted or deleted by later recovery.
 */
export function createWorkspace(request: CreateRequest) {
  return Effect.gen(function* () {
    yield* validateTicket(request.ticket);
    if (request.branch !== undefined && request.type !== undefined)
      return yield* Effect.fail(
        outpostError("invalid-arguments", "Pass either --type or --branch.")
      );
    const branch = request.branch ?? `${request.type ?? "feat"}/${request.ticket}`;
    yield* validateBranchName(branch);
    if (request.base !== undefined) yield* validateBranchName(request.base, "Base branch");
    const initial = yield* loadState();

    if (request.dryRun) {
      const { plans, folder } = yield* preflight(initial, request, branch);
      // Offline previews use the same read-only cache lookup as offline creation; online
      // previews name the base that will be fetched, never contacting the remote.
      const members = yield* Effect.forEach(plans, ({ repo, path }) =>
        Effect.gen(function* () {
          const cached = request.offline
            ? yield* cachedBase(initial.home, repo, request.base)
            : undefined;
          return {
            id: repo.id,
            path,
            branch,
            base: cached?.branch ?? request.base ?? repo.baseBranch ?? "remote HEAD",
            baseCommit: cached?.commit ?? null,
            fetched: false,
          } satisfies CreatedMember;
        })
      );
      return {
        ticket: request.ticket,
        path: folder,
        branch,
        dryRun: true,
        offline: request.offline,
        members,
      } satisfies CreateResult;
    }

    return yield* Effect.scoped(
      Effect.gen(function* () {
        yield* acquireHomeLock(initial.home, "create");
        const state = yield* loadState();
        const { plans, folder } = yield* preflight(state, request, branch);
        const bases = yield* Effect.forEach(
          plans,
          (plan) =>
            selectBase(state.home, plan.repo, { base: request.base, offline: request.offline }),
          { concurrency: 4 }
        );
        // Stores may be new; branch absence is now provable everywhere.
        yield* Effect.forEach(plans, (plan) => requireBranchAbsent(plan.store, plan.repo, branch));
        const manifest: Manifest = {
          version: MANIFEST_VERSION,
          ticket: request.ticket,
          branch,
          root: state.config.worktreesRoot,
          createdAt: new Date().toISOString(),
          members: plans.map((plan, index) => ({
            id: plan.repo.id,
            remoteUrl: plan.repo.remoteUrl,
            base: bases[index]?.branch as string,
            baseCommit: bases[index]?.commit as string,
            state: "pending",
          })),
        };
        return yield* materialize(state, manifest, folder, plans).pipe(
          Effect.map(
            (): CreateResult => ({
              ticket: request.ticket,
              path: folder,
              branch,
              dryRun: false,
              offline: request.offline,
              members: plans.map((plan, index) => ({
                id: plan.repo.id,
                path: plan.path,
                branch,
                base: bases[index]?.branch as string,
                baseCommit: bases[index]?.commit as string,
                fetched: bases[index]?.fetched as boolean,
              })),
            })
          )
        );
      })
    );
  });
}

type Plan = { repo: Repository; store: string; path: string };

function materialize(state: State, manifest: Manifest, folder: string, plans: readonly Plan[]) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(state.config.worktreesRoot, { recursive: true });
    // Exclusive: a concurrently created folder is never adopted.
    yield* fs
      .makeDirectory(folder)
      .pipe(
        Effect.mapError(() =>
          outpostError(
            "workspace-exists",
            `${folder} appeared during creation; Outpost will not adopt it.`
          )
        )
      );
    let members: Member[] = [...manifest.members];
    const record = () => writeManifest(state.home, { ...manifest, members });
    const created = new Set<string>();
    const work = Effect.gen(function* () {
      yield* record();
      for (const plan of plans) {
        const member = members.find((candidate) => candidate.id === plan.repo.id) as Member;
        yield* git(plan.store, [
          "worktree",
          "add",
          "--quiet",
          "--no-track",
          "-b",
          manifest.branch,
          plan.path,
          member.baseCommit,
        ]);
        created.add(plan.repo.id);
        members = members.map((candidate) =>
          candidate.id === plan.repo.id ? { ...candidate, state: "active" } : candidate
        );
        yield* record();
      }
      yield* writeAgents(folder, renderAgentsMarkdown(manifest, state.config.extraInstructions));
    });
    yield* work.pipe(
      Effect.mapError(asOutpostError()),
      Effect.onExit((exit) =>
        Exit.isSuccess(exit)
          ? Effect.void
          : rollback(state, manifest, folder, plans, created).pipe(Effect.ignore)
      )
    );
  });
}

/**
 * Undoes only what this process confirmed it created and nobody has touched since: a clean
 * worktree still at its base commit, and its branch. Anything else stays recorded.
 */
function rollback(
  state: State,
  manifest: Manifest,
  folder: string,
  plans: readonly Plan[],
  created: ReadonlySet<string>
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const remaining: Member[] = [];
    for (const plan of [...plans].reverse()) {
      const member = manifest.members.find((candidate) => candidate.id === plan.repo.id) as Member;
      const ref = `refs/heads/${manifest.branch}`;
      if (created.has(plan.repo.id)) {
        // Work added while the create was running is never discarded: such a member stays.
        const status = yield* readWorktreeStatus(plan.path).pipe(Effect.option);
        const untouched =
          Option.isSome(status) &&
          !hasChanges(status.value.changes) &&
          status.value.branch === manifest.branch &&
          status.value.head === member.baseCommit;
        const removed = untouched
          ? yield* gitResult(plan.store, ["worktree", "remove", plan.path])
          : undefined;
        if (removed?.exitCode !== 0) {
          remaining.unshift({ ...member, state: "active" });
          continue;
        }
        const deleted = yield* deleteBranchAt(plan.store, manifest.branch, member.baseCommit);
        if (deleted !== "deleted") remaining.unshift({ ...member, state: "retained" });
        continue;
      }
      const leftover =
        (yield* fs.exists(plan.path)) || (yield* resolveCommit(plan.store, ref)) !== null;
      if (leftover) remaining.unshift(member);
    }
    if ((yield* inspectAgents(folder)) === "generated") yield* fs.remove(yield* agentsPath(folder));
    if (remaining.length > 0) {
      yield* writeManifest(state.home, { ...manifest, members: remaining });
      return;
    }
    yield* fs.remove(yield* manifestPath(state.home, manifest.ticket), { force: true });
    yield* removeEmptyDirectory(folder).pipe(Effect.ignore);
  });
}

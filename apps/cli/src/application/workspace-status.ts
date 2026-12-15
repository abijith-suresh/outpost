import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { loadState, type State } from "../config.js";
import {
  gitResult,
  listWorktrees,
  readWorktreeStatus,
  resolveCommit,
  type WorkingChanges,
  type WorktreeEntry,
} from "../git.js";
import { asOutpostError, outpostError } from "../outpost-error.js";
import { getCanonicalPortablePathKey } from "../path-safety.js";
import { inspectStore, storePath } from "../repository-store.js";
import { type AgentsState, inspectAgents } from "../workspace-agents.js";
import {
  type Manifest,
  type Member,
  memberPath,
  readManifest,
  trustRoot,
  workspacePath,
} from "../workspace-manifest.js";

export type BlockerCode =
  | "unconfirmed"
  | "missing"
  | "foreign"
  | "unknown"
  | "detached"
  | "wrong-branch"
  | "worktree-removed"
  | "untrusted";

export type Blocker = { code: BlockerCode; message: string };

export type MemberInspection = {
  id: string;
  state: Member["state"];
  path: string;
  store: string;
  /** present: an Outpost worktree of this store is at path. */
  worktree: "present" | "missing" | "foreign" | "unknown" | "none";
  registered: boolean;
  locked: boolean;
  expectedBranch: string;
  branch: string | null;
  head: string | null;
  /** Commit of the ticket branch in the store, or null if it no longer exists. */
  branchTip: string | null;
  base: { branch: string; commit: string };
  changes: WorkingChanges | null;
  blocker: Blocker | null;
};

function sameWorktree(entry: WorktreeEntry, key: string) {
  return getCanonicalPortablePathKey(entry.path).pipe(Effect.map((candidate) => candidate === key));
}

function samePath(left: string, right: string) {
  return Effect.gen(function* () {
    return (
      (yield* getCanonicalPortablePathKey(left)) === (yield* getCanonicalPortablePathKey(right))
    );
  });
}

function isSymlink(path: string) {
  return Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.readLink(path).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    )
  );
}

/**
 * Why this member's store cannot be trusted, or null. The registration and the store's own
 * marker and origin must still name the remote recorded at creation, so a repointed store
 * or a reused id is never fetched from, inspected as ours or mutated.
 */
function untrustedStore(state: State, member: Member) {
  return Effect.gen(function* () {
    const registered = state.registry.repositories.find((repo) => repo.id === member.id);
    if (!registered)
      return `${member.id} is no longer registered. Register ${member.remoteUrl} as ${member.id} again before changing this workspace.`;
    if (registered.remoteUrl !== member.remoteUrl)
      return `${member.id} is now registered for a different remote than this workspace used. Outpost will not use it for this ticket.`;
    const store = yield* inspectStore(state.home, member).pipe(Effect.result);
    if (Result.isFailure(store)) return store.failure.message;
    if (store.success === "absent" && member.state !== "pending")
      return `The store for ${member.id} is missing.`;
    return null;
  });
}

/** Read-only member inspection shared by status and remove. Never fetches or writes. */
export function inspectMember(state: State, manifest: Manifest, member: Member) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const store = yield* storePath(state.home, member.id);
    const path = yield* memberPath(manifest, member.id);
    const result: MemberInspection = {
      id: member.id,
      state: member.state,
      path,
      store,
      worktree: "none",
      registered: false,
      locked: false,
      expectedBranch: manifest.branch,
      branch: null,
      head: null,
      branchTip: null,
      base: { branch: member.base, commit: member.baseCommit },
      changes: null,
      blocker: null,
    };
    const block = (code: BlockerCode, message: string) => {
      result.blocker = { code, message };
    };
    const exists = yield* fs.exists(path);
    const untrusted = yield* untrustedStore(state, member);
    if (untrusted !== null) {
      result.worktree = exists ? "unknown" : "missing";
      block("untrusted", untrusted);
      return result;
    }
    const storeExists = yield* fs.exists(store);
    if (storeExists)
      result.branchTip = yield* resolveCommit(store, `refs/heads/${manifest.branch}`);
    // Registration and locks are reported for every state; a missing folder can still be a
    // registered, locked worktree (say on an unmounted drive), and removal must see that lock.
    const key = yield* getCanonicalPortablePathKey(path);
    const entries = storeExists
      ? yield* listWorktrees(store).pipe(Effect.orElseSucceed(() => []))
      : [];
    let entry: WorktreeEntry | undefined;
    for (const candidate of entries)
      if (yield* sameWorktree(candidate, key)) {
        entry = candidate;
        result.registered = true;
        result.locked = candidate.locked;
      }

    if (member.state === "pending") {
      block(
        "unconfirmed",
        `Creation of ${member.id} was interrupted before Outpost confirmed it. Outpost will not adopt or delete ${path} or branch ${manifest.branch}; inspect them with git -C ${store} worktree list, remove anything unwanted with Git, then rerun outpost remove.`
      );
      result.worktree = exists ? "unknown" : "missing";
      return result;
    }
    if (member.state === "retained") {
      result.worktree = "none";
      block(
        "worktree-removed",
        `The worktree was removed and branch ${manifest.branch} was kept${result.branchTip ? ` at ${result.branchTip}` : ""} in ${store}. Rerun outpost remove after it is merged, or approve discarding it.`
      );
      return result;
    }
    if (!exists) {
      result.worktree = "missing";
      block("missing", `${path} does not exist.`);
      return result;
    }
    // The path must be this store's own linked worktree: registered there, not reached
    // through a symlink, and with its Git directory inside the store's worktrees folder.
    const dirs = yield* gitResult(path, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
      "--absolute-git-dir",
    ]);
    const [common, gitDir] = dirs.stdout.trim().split("\n");
    const owned =
      entry !== undefined &&
      dirs.exitCode === 0 &&
      common !== undefined &&
      gitDir !== undefined &&
      !(yield* isSymlink(path)) &&
      (yield* samePath(common, store)) &&
      (yield* getCanonicalPortablePathKey(gitDir)).startsWith(
        `${yield* getCanonicalPortablePathKey(`${store}/worktrees`)}/`
      );
    if (!owned) {
      result.worktree = "foreign";
      block(
        "foreign",
        `${path} is not this workspace's worktree of ${store}. Outpost will not touch it.`
      );
      return result;
    }
    const status = yield* readWorktreeStatus(path).pipe(Effect.option);
    if (Option.isNone(status)) {
      result.worktree = "unknown";
      block("unknown", `git status failed in ${path}.`);
      return result;
    }
    result.worktree = "present";
    result.branch = status.value.branch;
    result.head = status.value.head;
    result.changes = status.value.changes;
    if (result.branch === null)
      block(
        "detached",
        `HEAD is detached at ${result.head ?? "an unknown commit"}; commits made here are only reachable from this checkout. Check out ${manifest.branch}, or keep the work on a branch, before removing.`
      );
    else if (result.branch !== manifest.branch)
      block(
        "wrong-branch",
        `${result.branch} is checked out instead of ${manifest.branch}. Check out ${manifest.branch} before removing; Outpost only removes checkouts of its own branch.`
      );
    else if (entry?.branch !== `refs/heads/${manifest.branch}` || entry.head !== result.head)
      block("unknown", `Git's worktree record for ${path} disagrees with its checkout.`);
    return result;
  }).pipe(Effect.mapError(asOutpostError("invalid-state")));
}

export type WorkspaceInspection = {
  manifest: Manifest;
  path: string;
  agents: AgentsState;
  members: MemberInspection[];
};

/**
 * The ticket folder must be the real <root>/<ticket>, not a symlink or junction to somewhere
 * else, before anything inside it is inspected or removed.
 */
function verifyFolder(manifest: Manifest, folder: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(folder))) return;
    const root = yield* fs.realPath(manifest.root).pipe(Effect.orElseSucceed(() => manifest.root));
    if ((yield* isSymlink(folder)) || !(yield* samePath(folder, `${root}/${manifest.ticket}`)))
      return yield* Effect.fail(
        outpostError(
          "invalid-state",
          `${folder} is a link or resolves outside ${manifest.root}. Outpost will not inspect or change it.`
        )
      );
  });
}

export function inspectWorkspace(state: State, ticket: string) {
  return Effect.gen(function* () {
    const manifest = yield* readManifest(state.home, ticket);
    yield* trustRoot(state.config, manifest);
    const path = yield* workspacePath(manifest);
    yield* verifyFolder(manifest, path);
    return {
      manifest,
      path,
      agents: yield* inspectAgents(path),
      members: yield* Effect.forEach(
        manifest.members,
        (member) => inspectMember(state, manifest, member),
        // Each member runs several Git children; a few at a time keeps large tickets bounded.
        { concurrency: 4 }
      ),
    } satisfies WorkspaceInspection;
  });
}

function presentMember(member: MemberInspection) {
  return {
    id: member.id,
    state: member.state,
    path: member.path,
    store: member.store,
    worktree: member.worktree,
    locked: member.locked,
    expectedBranch: member.expectedBranch,
    branch: member.branch,
    head: member.head,
    branchTip: member.branchTip,
    base: member.base,
    changes: member.changes,
    blockers: member.blocker ? [member.blocker] : [],
  };
}

/** One read-only report for resuming work: ready means every member is usable as recorded. */
export function workspaceStatus(ticket: string) {
  return Effect.gen(function* () {
    const state = yield* loadState();
    const inspection = yield* inspectWorkspace(state, ticket);
    const members = inspection.members.map(presentMember);
    return {
      ticket: inspection.manifest.ticket,
      path: inspection.path,
      branch: inspection.manifest.branch,
      createdAt: inspection.manifest.createdAt,
      ready: inspection.members.every((member) => member.blocker === null),
      agents: inspection.agents,
      members,
    };
  });
}

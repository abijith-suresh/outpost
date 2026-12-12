import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { loadState, type State } from "../config.js";
import {
  gitResult,
  listWorktrees,
  readWorktreeStatus,
  resolveCommit,
  type WorkingChanges,
  type WorktreeEntry,
} from "../git.js";
import { asOutpostError } from "../outpost-error.js";
import { getCanonicalPortablePathKey } from "../path-safety.js";
import { storePath } from "../repository-store.js";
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
  | "worktree-removed";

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
  blockers: Blocker[];
};

function sameWorktree(entry: WorktreeEntry, key: string) {
  return getCanonicalPortablePathKey(entry.path).pipe(Effect.map((candidate) => candidate === key));
}

/** Read-only member inspection shared by status and remove. Never fetches or writes. */
export function inspectMember(home: string, manifest: Manifest, member: Member) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const store = yield* storePath(home, member.id);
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
      blockers: [],
    };
    const block = (code: BlockerCode, message: string) => result.blockers.push({ code, message });
    const storeExists = yield* fs.exists(store);
    if (storeExists)
      result.branchTip = yield* resolveCommit(store, `refs/heads/${manifest.branch}`);
    const key = yield* getCanonicalPortablePathKey(path);
    const entries = storeExists
      ? yield* listWorktrees(store).pipe(Effect.orElseSucceed(() => []))
      : [];
    for (const entry of entries)
      if (yield* sameWorktree(entry, key)) {
        result.registered = true;
        result.locked = entry.locked;
      }
    const exists = yield* fs.exists(path);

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
    const common = yield* gitResult(path, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
    const owned =
      result.registered &&
      common.exitCode === 0 &&
      (yield* getCanonicalPortablePathKey(common.stdout.trim())) ===
        (yield* getCanonicalPortablePathKey(store));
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
      block("detached", `HEAD is detached; check out ${manifest.branch} to continue the ticket.`);
    else if (result.branch !== manifest.branch)
      block("wrong-branch", `${result.branch} is checked out instead of ${manifest.branch}.`);
    return result;
  }).pipe(Effect.mapError(asOutpostError("invalid-state")));
}

export type WorkspaceInspection = {
  manifest: Manifest;
  path: string;
  agents: AgentsState;
  members: MemberInspection[];
};

export function inspectWorkspace(state: State, ticket: string) {
  return Effect.gen(function* () {
    const manifest = yield* readManifest(state.home, ticket);
    yield* trustRoot(state.config, manifest);
    const path = yield* workspacePath(manifest);
    return {
      manifest,
      path,
      agents: yield* inspectAgents(path),
      members: yield* Effect.forEach(manifest.members, (member) =>
        inspectMember(state.home, manifest, member)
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
    blockers: member.blockers,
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
      ready: members.every((member) => member.blockers.length === 0),
      agents: inspection.agents,
      members,
    };
  });
}

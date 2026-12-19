import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import type { BlockerCode, Data, Input, StatusMember } from "../protocol.js";
import { loadState, type State } from "./config.js";
import { gitResult, listWorktrees, readRefTip, readWorktreeStatus } from "./git.js";
import { COMMIT_HASH } from "./names.js";
import { asOutpostError, outpostError } from "./outpost-error.js";
import { getCanonicalPortablePathKey } from "./path-safety.js";
import { inspectStore, storePath } from "./repository-store.js";
import { inspectAgents } from "./workspace-agents.js";
import {
  type Manifest,
  type Member,
  memberPath,
  readManifest,
  trustRoot,
  workspacePath,
} from "./workspace-manifest.js";

export type MemberInspection = StatusMember & {
  registered: boolean;
  /** Another worktree of this store inside the checkout. */
  nested: string | null;
  submodules: boolean;
};

/** Even an absent path and branch can leave a registered (possibly locked) worktree. */
export function isEmptyPending(member: MemberInspection) {
  return (
    member.blockers[0]?.code === "unconfirmed" &&
    member.worktree === "missing" &&
    !member.registered &&
    member.branchTip === null
  );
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

export function inspectMember(state: State, manifest: Manifest, member: Member) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const store = storePath(state.home, member.id);
    const path = memberPath(manifest, member.id);
    const result: MemberInspection = {
      id: member.id,
      state: member.state,
      path,
      store,
      worktree: "none",
      registered: false,
      nested: null,
      submodules: false,
      locked: false,
      expectedBranch: manifest.branch,
      branch: null,
      head: null,
      branchTip: null,
      base: { branch: member.base, commit: member.baseCommit },
      changes: null,
      blockers: [],
    };
    const block = (code: BlockerCode, message: string): MemberInspection => ({
      ...result,
      blockers: [{ code, message }],
    });
    const exists = yield* fs.exists(path);
    result.worktree = exists ? "unknown" : "missing";
    const registered = state.registry.repositories.find((repo) => repo.id === member.id);
    if (!registered)
      return block(
        "untrusted",
        `${member.id} is no longer registered. Register ${member.remoteUrl} as ${member.id} again before changing this workspace.`
      );
    if (registered.remoteUrl !== member.remoteUrl)
      return block(
        "untrusted",
        `${member.id} is now registered for a different remote than this workspace used. Outpost will not use it for this ticket.`
      );
    const inspected = yield* inspectStore(state.home, member).pipe(Effect.result);
    if (Result.isFailure(inspected)) return block("untrusted", inspected.failure.message);
    if (inspected.success === "absent" && member.state !== "pending")
      return block("untrusted", `The store for ${member.id} is missing.`);

    // Missing folders can still have locked registrations, even on an unmounted drive.
    const ref = `refs/heads/${manifest.branch}`;
    const entries = inspected.success === "ready" ? yield* listWorktrees(store) : [];
    const key = yield* getCanonicalPortablePathKey(path);
    let entry: (typeof entries)[number] | undefined;
    for (const candidate of entries) {
      const candidateKey = yield* getCanonicalPortablePathKey(candidate.path);
      if (candidateKey.startsWith(`${key}/`) && (yield* fs.exists(candidate.path)))
        result.nested = candidate.path;
      if (candidateKey !== key) continue;
      if (entry) return block("unknown", `Multiple worktree registrations match ${path}.`);
      entry = candidate;
      result.registered = true;
      result.locked = candidate.locked;
    }
    // Git already resolves the checked-out branch in worktree list. Cross-check it
    // against the checkout below. Other states need a separate lookup in the store.
    if (inspected.success === "ready")
      result.branchTip =
        entry?.branch === ref &&
        entry.head &&
        COMMIT_HASH.test(entry.head) &&
        !/^0+$/.test(entry.head)
          ? entry.head
          : yield* readRefTip(store, ref);

    if (member.state === "pending") {
      return block(
        "unconfirmed",
        `Creation of ${member.id} was interrupted before Outpost confirmed it. Outpost will not adopt or delete ${path} or branch ${manifest.branch}; inspect them with git -C ${store} worktree list, remove anything unwanted with Git, then rerun outpost remove.`
      );
    }
    if (member.state === "retained") {
      result.worktree = "none";
      return block(
        "worktree-removed",
        `The worktree was removed and branch ${manifest.branch} was kept${result.branchTip ? ` at ${result.branchTip}` : ""} in ${store}. Rerun outpost remove after it is merged, or approve discarding it.`
      );
    }
    if (!exists && entry && entry.branch !== ref)
      return block(
        "unknown",
        `${path} is missing, but Git last recorded it away from ${manifest.branch} at ${entry.head}. Restore the folder, or keep that commit on a branch and run git worktree prune.`
      );
    if (!exists)
      return block(
        "missing",
        entry
          ? `${path} does not exist, but Git still tracks it. If the folder was moved, put it back: removing it now loses its staged changes and any commits made only in submodules. Otherwise removing it needs --force after the user approves.`
          : `${path} does not exist.`
      );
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
      !dirs.stdoutTruncated &&
      common !== undefined &&
      gitDir !== undefined &&
      !(yield* isSymlink(path)) &&
      (yield* samePath(common, store)) &&
      (yield* getCanonicalPortablePathKey(gitDir)).startsWith(
        `${yield* getCanonicalPortablePathKey(`${store}/worktrees`)}/`
      );
    if (!owned) {
      result.worktree = "foreign";
      return block(
        "foreign",
        `${path} is not this workspace's worktree of ${store}. Outpost will not touch it.`
      );
    }
    const status = yield* readWorktreeStatus(path).pipe(Effect.option);
    if (Option.isNone(status)) return block("unknown", `git status failed in ${path}.`);
    result.worktree = "present";
    result.submodules = yield* fs.exists(`${gitDir}/modules`);
    result.branch = status.value.branch;
    result.head = status.value.head;
    result.changes = status.value.changes;
    if (result.branch === null)
      return block(
        "detached",
        `HEAD is detached at ${result.head ?? "an unknown commit"}; commits made here are only reachable from this checkout. Check out ${manifest.branch}, or keep the work on a branch, before removing.`
      );
    if (result.branch !== manifest.branch)
      return block(
        "wrong-branch",
        `${result.branch} is checked out instead of ${manifest.branch}. Check out ${manifest.branch} before removing; Outpost only removes checkouts of its own branch.`
      );
    if (entry?.branch !== ref || entry.head !== result.head)
      return block("unknown", `Git's worktree record for ${path} disagrees with its checkout.`);
    return result;
  }).pipe(Effect.mapError(asOutpostError("invalid-state")));
}

export type WorkspaceInspection = Effect.Success<ReturnType<typeof inspectWorkspace>>;

// A replaced ticket folder could redirect every member check to another workspace.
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
    const path = workspacePath(manifest);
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
    };
  }).pipe(Effect.mapError(asOutpostError("invalid-state")));
}

export function workspaceStatus({ ticket }: Input<"status">) {
  return Effect.gen(function* () {
    const { manifest, path, agents, members } = yield* inspectWorkspace(yield* loadState(), ticket);
    return {
      ticket,
      path,
      agents,
      branch: manifest.branch,
      createdAt: manifest.createdAt,
      ready: members.every((member) => member.blockers.length === 0),
      members: members.map(
        ({ registered: _registered, nested: _nested, submodules: _submodules, ...member }) => member
      ),
    } satisfies Data<"status">;
  });
}

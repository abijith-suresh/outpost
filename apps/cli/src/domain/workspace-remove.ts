import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { ChangedFiles, Data, Input, RemoveBlocker, RemovedMember } from "../protocol.js";
import { loadForMutation, saveDefaultBranches } from "./config.js";
import {
  deleteBranchAt,
  gitReason,
  gitResult,
  hasChanges,
  inStore,
  listChangedPaths,
  readRefTip,
} from "./git.js";
import { COMMIT_HASH } from "./names.js";
import { findOpenFolder } from "./open-folder.js";
import { asOutpostError, outpostError } from "./outpost-error.js";
import { fetchBranch, refreshRemoteHead } from "./repository-store.js";
import { removeEmptyDirectory } from "./store.js";
import { agentsPath, inspectAgents } from "./workspace-agents.js";
import { deleteManifest, type Member, writeManifest } from "./workspace-manifest.js";
import {
  inspectMember,
  inspectWorkspace,
  isEmptyPending,
  lockedMessage,
  type MemberInspection,
  type WorkspaceInspection,
} from "./workspace-status.js";

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function describeFiles(files: ChangedFiles) {
  return [
    files.modifiedCount && plural(files.modifiedCount, "modified file"),
    files.untrackedCount && plural(files.untrackedCount, "untracked file"),
    files.ignoredCount && plural(files.ignoredCount, "ignored file"),
    files.submodules && "submodules",
  ]
    .filter(Boolean)
    .join(", ");
}

/** Only local changes, an edited AGENTS.md and a moved folder are the user's to approve. */
function memberBlocker(member: MemberInspection, force: boolean): RemoveBlocker | undefined {
  const { id, path, changes, files, locked, nested, submodules, blockers } = member;
  for (const { code, message } of blockers) {
    if (code === "worktree-removed") continue;
    if (code === "missing" && (force || !member.registered)) continue;
    if (code === "unconfirmed" && isEmptyPending(member)) continue;
    return { member: id, code, message, overridable: code === "missing" };
  }
  if (locked)
    return { member: id, code: "locked", message: lockedMessage(path), overridable: false };
  if (nested)
    return {
      member: id,
      code: "foreign",
      message: `${path} contains another worktree, ${nested}. Move or remove it with Git first.`,
      overridable: false,
    };
  if (!force && changes && files && (hasChanges(changes) || submodules))
    return {
      member: id,
      code: "dirty",
      message: `${id} has ${describeFiles(files)}.`,
      overridable: true,
      files,
    };
}

function blockersOf(inspection: WorkspaceInspection, force: boolean) {
  const blockers: RemoveBlocker[] = [];
  for (const member of inspection.members) {
    const blocker = memberBlocker(member, force);
    if (blocker) blockers.push(blocker);
  }
  if (inspection.agents === "modified" && !force)
    blockers.push({
      member: null,
      code: "agents-modified",
      message: `${inspection.path}/AGENTS.md was edited after Outpost generated it.`,
      overridable: true,
    });
  return blockers;
}

function inUse(member: MemberInspection) {
  return Effect.gen(function* () {
    const open = member.worktree === "present" && (yield* findOpenFolder(member.path));
    if (!open) return;
    const blocker: RemoveBlocker = {
      member: member.id,
      code: "in-use",
      message: `${open} is open in another program, such as a terminal or a coding agent. Close it or move it to another folder first.`,
      overridable: false,
    };
    return blocker;
  });
}

function findBlockers(inspection: WorkspaceInspection, force: boolean) {
  return Effect.gen(function* () {
    const blockers = blockersOf(inspection, force);
    // Look inside the folders only once they are known to be this workspace's own.
    if (blockers.every((blocker) => blocker.overridable))
      for (const member of inspection.members) {
        const blocker = yield* inUse(member);
        if (blocker) blockers.push(blocker);
      }
    return blockers;
  });
}

const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * Everything removing this member would discard. The inspection's file lists stop at 20 paths,
 * so this lists every changed or untracked path with its size and times. Contents aren't read,
 * and ignored files count only through the inspection.
 */
function memberFingerprint(member: MemberInspection) {
  return Effect.gen(function* () {
    const paths = member.worktree === "present" ? yield* listChangedPaths(member.path) : [];
    const stats = yield* Effect.forEach(
      paths,
      ({ path }) =>
        Effect.promise(() =>
          lstat(join(member.path, path), { bigint: true }).then(
            (stat) => [`${stat.size}`, `${stat.mtimeNs}`, `${stat.ctimeNs}`],
            () => null
          )
        ),
      { concurrency: 16 }
    );
    return sha256({ member, paths, stats });
  });
}

function agentsFingerprint(workspace: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = agentsPath(workspace);
    if (!(yield* fs.exists(file))) return null;
    return createHash("sha256")
      .update(yield* fs.readFile(file))
      .digest("hex");
  });
}

/** Binds an approval to what the user reviewed: any change that removal would discard changes it. */
function review(inspection: WorkspaceInspection) {
  return Effect.gen(function* () {
    const members = yield* Effect.forEach(inspection.members, memberFingerprint, {
      concurrency: 4,
    });
    const agents = yield* agentsFingerprint(inspection.path);
    const { manifest } = inspection;
    return {
      members,
      agents,
      fingerprint: sha256({ manifest, state: inspection.agents, agents, members }),
    };
  });
}

/** 0: contained, 1: not contained, other: unknown. */
function containment(store: string, tip: string, target: string) {
  return tip === target
    ? Effect.succeed(0)
    : gitResult(store, [...inStore, "merge-base", "--is-ancestor", tip, target], {
        env: { GIT_NO_REPLACE_OBJECTS: "1" },
      }).pipe(Effect.map((result) => result.exitCode));
}

/** Whether the branch is in its base as last fetched. Removal fetches again before it decides. */
function cachedMerge(member: MemberInspection) {
  return Effect.gen(function* () {
    if (member.state === "pending" || !member.branchTip) return null;
    const target = yield* readRefTip(
      member.store,
      `refs/remotes/origin/${member.base.branch}`
    ).pipe(Effect.orElseSucceed(() => null));
    if (!target) return null;
    const code = yield* containment(member.store, member.branchTip, target);
    return code === 0 ? true : code === 1 ? false : null;
  });
}

type Branch = RemovedMember["branch"];
type Target = { commit: string } | { reason: "fetch-failed" | "target-missing" };

function branchPlan(
  member: MemberInspection,
  approved: string | undefined,
  offline: boolean,
  merged: boolean | null,
  tip = member.branchTip
): Branch {
  const base = { name: member.expectedBranch, tip, base: member.base.branch, merged };
  if (member.state === "pending") return { ...base, outcome: "kept", reason: "pending" };
  if (tip === null) return { ...base, outcome: "missing" };
  if (approved !== undefined)
    return approved === tip
      ? { ...base, outcome: "would-delete", reason: "approved" }
      : { ...base, outcome: "kept", reason: "approval-stale" };
  if (offline) return { ...base, outcome: "kept", reason: "offline" };
  return { ...base, outcome: "verify-on-removal" };
}

function disposeBranch(
  member: MemberInspection,
  approved: string | undefined,
  target: Target | undefined,
  merged: boolean | null
) {
  return Effect.gen(function* () {
    // Worktree removal may have raced a ref change. Use this tip all the way to update-ref.
    const tip = yield* readRefTip(member.store, `refs/heads/${member.expectedBranch}`);
    const branch = branchPlan(member, approved, !target, merged, tip);
    if (!tip || branch.outcome === "kept") return branch;
    if (target) {
      branch.outcome = "kept";
      if ("reason" in target) return { ...branch, reason: target.reason };
      if ((yield* containment(member.store, tip, target.commit)) !== 0)
        return { ...branch, merged: false, reason: "not-merged" as const };
      branch.merged = true;
      branch.reason = "merged";
    }
    const outcome = yield* deleteBranchAt(member.store, branch.name, tip);
    if (outcome === "deleted") branch.outcome = "deleted";
    else {
      branch.outcome = "kept";
      branch.reason = outcome;
    }
    return branch;
  });
}

export function removeWorkspace({
  ticket,
  discard,
  dryRun,
  force,
  offline,
  expect,
}: Input<"remove">) {
  return Effect.gen(function* () {
    const approvals = new Map(Object.entries(discard));
    for (const [id, tip] of approvals)
      if (!id || !COMMIT_HASH.test(tip))
        return yield* Effect.fail(
          outpostError(
            "invalid-arguments",
            "--discard-branch takes <repo>=<full branch tip commit>, once per repository.",
            "Copy the command that outpost remove printed."
          )
        );
    // Only the manager passes `expect`. The CLI's --force approves whatever is there.
    const reviewed = expect !== undefined && !dryRun;
    const changedSinceReview = (current: WorkspaceInspection) =>
      Effect.gen(function* () {
        // Fingerprints cost two more Git processes per repository. The CLI never compares them.
        if (!dryRun && !reviewed) return;
        const found = yield* review(current);
        if (reviewed && found.fingerprint !== expect)
          return yield* Effect.fail(
            outpostError("workspace-changed", `${ticket} changed since it was reviewed.`)
          );
        return found;
      });

    const state = yield* loadForMutation("remove", dryRun);
    let inspection = yield* inspectWorkspace(state, ticket);
    const { manifest, path } = inspection;
    for (const id of approvals.keys())
      if (!manifest.members.some((member) => member.id === id))
        return yield* Effect.fail(
          outpostError(
            "invalid-arguments",
            `--discard-branch names ${id}, which is not in ${ticket}.`,
            "Copy the command that outpost remove printed."
          )
        );
    let seen = yield* changedSinceReview(inspection);

    let blockers = yield* findBlockers(inspection, force);
    const targets = new Map<string, Target>();
    const heads = new Map<string, string>();
    if (!dryRun && blockers.length === 0) {
      // Capture the fetched commits. A tracking ref can move while we inspect the other members.
      if (!offline)
        yield* Effect.forEach(
          inspection.members,
          (member) =>
            Effect.gen(function* () {
              if (member.state === "pending" || !member.branchTip || approvals.has(member.id))
                return;
              const target = yield* fetchBranch(member.store, member, member.base.branch).pipe(
                Effect.map((commit) => ({ commit })),
                Effect.catch((error) =>
                  Effect.succeed<Target>({
                    reason: error.reason === "base-missing" ? "target-missing" : "fetch-failed",
                  })
                )
              );
              targets.set(member.id, target);
              const head = "commit" in target && (yield* refreshRemoteHead(member.store, member));
              if (head) heads.set(member.id, head);
            }),
          { concurrency: 4, discard: true }
        );
      // Members were checked against the registry, so their ids still name the same remotes.
      yield* saveDefaultBranches(state, heads);

      // Work added in any member during fetch must stop the whole removal.
      inspection = yield* inspectWorkspace(state, ticket);
      if (JSON.stringify(inspection.manifest) !== JSON.stringify(manifest))
        return yield* Effect.fail(
          outpostError("invalid-state", `The record for ${ticket} changed during removal.`)
        );
      // Every member is checked against this state again immediately before it is removed.
      seen = yield* changedSinceReview(inspection);
      blockers = yield* findBlockers(inspection, force);
    }
    const { agents } = inspection;
    const merged = yield* Effect.forEach(inspection.members, cachedMerge, { concurrency: 4 });
    const reports = inspection.members.map(
      (member, index): RemovedMember => ({
        id: member.id,
        path: member.path,
        store: member.store,
        changes: member.changes,
        worktree:
          member.state !== "active"
            ? "absent"
            : !dryRun
              ? "kept"
              : member.worktree === "missing"
                ? "absent"
                : "would-remove",
        branch: branchPlan(member, approvals.get(member.id), offline, merged[index]),
      })
    );
    const result: Data<"remove"> = {
      ticket,
      path,
      dryRun,
      ...(seen && { fingerprint: seen.fingerprint }),
      status: blockers.length ? "blocked" : "preview",
      blockers,
      members: reports,
      agents,
      leftovers: [],
      manifest: "kept",
    };
    if (dryRun || blockers.length) return result;

    const remaining = new Map<string, Member>(
      manifest.members.map((member) => [member.id, member])
    );
    let removedWorktree = false;
    for (const [index, record] of manifest.members.entries()) {
      const report = reports[index];
      // Earlier removals can take time. Confirm this checkout again immediately before changing it.
      const member = yield* inspectMember(state, manifest, record);
      const changed = memberBlocker(member, force) ?? (yield* inUse(member));
      if (
        changed ||
        member.head !== inspection.members[index].head ||
        (reviewed && (yield* memberFingerprint(member)) !== seen?.members[index])
      ) {
        blockers.push({
          member: member.id,
          code: "changed",
          message: `${member.id} changed during removal${changed ? `: ${changed.message}` : "."} Nothing more was removed.`,
          overridable: false,
        });
        break;
      }
      if (member.state === "active" && member.registered) {
        // Let Git finish unregistering this checkout before releasing the home lock.
        const removed = yield* Effect.uninterruptible(
          gitResult(member.store, [
            ...inStore,
            "worktree",
            "remove",
            ...(force ? ["--force"] : []),
            member.path,
          ])
        );
        if (removed.exitCode !== 0) {
          blockers.push({
            member: member.id,
            code: "unknown",
            message: `Removing ${member.path} failed: ${gitReason(removed.stderr)}.`,
            overridable: false,
          });
          break;
        }
        removedWorktree = true;
      }
      report.worktree = member.worktree === "present" ? "removed" : "absent";
      if (member.state !== "pending")
        report.branch = yield* disposeBranch(
          member,
          approvals.get(member.id),
          targets.get(member.id),
          report.branch.merged
        );
      if (member.state !== "pending" && report.branch.outcome === "kept")
        remaining.set(member.id, { ...record, state: "retained" });
      else remaining.delete(member.id);
      // Keep the last record until cleanup succeeds.
      if (remaining.size)
        yield* writeManifest(state.home, { ...manifest, members: [...remaining.values()] });
    }
    if (blockers.length) {
      result.status = "partial";
      return result;
    }

    // A retry for retained branches must never touch a replacement folder. A member still active
    // means an earlier removal was interrupted before it could clean up.
    const current = yield* inspectAgents(path);
    const interrupted = manifest.members.some((member) => member.state === "active");
    if (removedWorktree || (interrupted && current === "generated")) {
      const fs = yield* FileSystem.FileSystem;
      if (current === "generated" || (current === "modified" && force && agents === "modified")) {
        if (reviewed && (yield* agentsFingerprint(path)) !== seen?.agents) {
          blockers.push({
            member: null,
            code: "changed",
            message: `${path}/AGENTS.md changed since it was reviewed. Nothing more was removed.`,
            overridable: false,
          });
          result.status = "partial";
          return result;
        }
        yield* fs.remove(agentsPath(path), { force: true });
      }
      yield* removeEmptyDirectory(path);
      if (yield* fs.exists(path))
        result.leftovers = (yield* fs.readDirectory(path)).sort().slice(0, 20);
    }
    if (!remaining.size) {
      yield* deleteManifest(state.home, ticket);
      result.manifest = "deleted";
    }
    result.status = "removed";
    return result;
  }).pipe(Effect.scoped, Effect.mapError(asOutpostError()));
}

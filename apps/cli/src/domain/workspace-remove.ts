import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { Data, Input, RemoveBlocker, RemovedMember } from "../protocol.js";
import { loadForMutation } from "./config.js";
import { deleteBranchAt, gitResult, hasChanges, inStore, readRefTip } from "./git.js";
import { COMMIT_HASH } from "./names.js";
import { asOutpostError, outpostError } from "./outpost-error.js";
import { fetchBranch } from "./repository-store.js";
import { removeEmptyDirectory } from "./store.js";
import { agentsPath, inspectAgents } from "./workspace-agents.js";
import { deleteManifest, type Member, writeManifest } from "./workspace-manifest.js";
import {
  inspectMember,
  inspectWorkspace,
  isEmptyPending,
  type MemberInspection,
  type WorkspaceInspection,
} from "./workspace-status.js";

function memberBlocker(member: MemberInspection, force: boolean): RemoveBlocker | undefined {
  const { id, path, changes, locked, nested, submodules, blockers } = member;
  for (const { code, message } of blockers) {
    if (code === "worktree-removed") continue;
    if (code === "missing" && (force || !member.registered)) continue;
    if (code === "unconfirmed" && isEmptyPending(member)) continue;
    return { member: id, code, message };
  }
  if (locked)
    return {
      member: id,
      code: "locked",
      message: `${path} is locked with git worktree lock. Unlock it with Git first.`,
    };
  if (nested)
    return {
      member: id,
      code: "foreign",
      message: `${path} contains another worktree, ${nested}. Move or remove it with Git first.`,
    };
  if (!force && changes && (hasChanges(changes) || submodules)) {
    const summary = Object.entries(changes)
      .filter(([, count]) => count > 0)
      .map(([label, count]) => `${count} ${label}`)
      .concat(submodules ? "submodule" : [])
      .join(", ");
    return {
      member: id,
      code: "dirty",
      message: `${path} has ${summary} entries. Ignored files such as .env, build output, nested repositories and commits made only in submodules are deleted too. Removing them needs --force after the user approves.`,
    };
  }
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
      message: `${inspection.path}/AGENTS.md was changed after Outpost generated it. Removing it needs --force after the user approves.`,
    });
  return blockers;
}

type Branch = RemovedMember["branch"];
type Target = { commit: string } | { reason: "fetch-failed" | "target-missing" };

function branchPlan(
  member: MemberInspection,
  approved: string | undefined,
  offline: boolean,
  tip = member.branchTip
): Branch {
  const base = { name: member.expectedBranch, tip, base: member.base.branch };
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
  target: Target | undefined
) {
  return Effect.gen(function* () {
    // Worktree removal may have raced a ref change. Use this tip all the way to update-ref.
    const tip = yield* readRefTip(member.store, `refs/heads/${member.expectedBranch}`);
    const branch = branchPlan(member, approved, !target, tip);
    if (!tip || branch.outcome === "kept") return branch;
    if (target) {
      branch.outcome = "kept";
      if ("reason" in target) return { ...branch, reason: target.reason };
      if (tip !== target.commit) {
        const merged = yield* gitResult(
          member.store,
          [...inStore, "merge-base", "--is-ancestor", tip, target.commit],
          { env: { GIT_NO_REPLACE_OBJECTS: "1" } }
        );
        if (merged.exitCode !== 0) return { ...branch, reason: "not-merged" as const };
      }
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

export function removeWorkspace({ ticket, discard, dryRun, force, offline }: Input<"remove">) {
  return Effect.gen(function* () {
    const approvals = new Map(Object.entries(discard));
    for (const [id, tip] of approvals)
      if (!id || !COMMIT_HASH.test(tip))
        return yield* Effect.fail(
          outpostError(
            "invalid-arguments",
            "--discard-branch takes <repo>=<full branch tip commit>, once per repository."
          )
        );

    const state = yield* loadForMutation("remove", dryRun);
    let inspection = yield* inspectWorkspace(state, ticket);
    const { manifest, path } = inspection;
    for (const id of approvals.keys())
      if (!manifest.members.some((member) => member.id === id))
        return yield* Effect.fail(
          outpostError(
            "invalid-arguments",
            `--discard-branch names ${id}, which is not a member of ${ticket}.`
          )
        );

    let blockers = blockersOf(inspection, force);
    const targets = new Map<string, Target>();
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
            }),
          { concurrency: 4, discard: true }
        );

      // Work added in any member during fetch must stop the whole removal.
      inspection = yield* inspectWorkspace(state, ticket);
      if (JSON.stringify(inspection.manifest) !== JSON.stringify(manifest))
        return yield* Effect.fail(
          outpostError("invalid-state", `The record for ${ticket} changed during removal.`)
        );
      blockers = blockersOf(inspection, force);
    }
    const { agents } = inspection;
    const reports = inspection.members.map(
      (member): RemovedMember => ({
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
        branch: branchPlan(member, approvals.get(member.id), offline),
      })
    );
    const result: Data<"remove"> = {
      ticket,
      path,
      dryRun,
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
      const changed = memberBlocker(member, force);
      if (changed || member.head !== inspection.members[index].head) {
        blockers.push({
          member: member.id,
          code: "changed",
          message: `${member.id} changed during removal${changed ? `: ${changed.message}` : "."} Nothing more was removed; check outpost status.`,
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
            message: `Removing ${member.path} failed: ${removed.stderr}`,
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
          targets.get(member.id)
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
      if (current === "generated" || (current === "modified" && force && agents === "modified"))
        yield* fs.remove(agentsPath(path), { force: true });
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

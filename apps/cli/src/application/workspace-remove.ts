import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { findRepository, loadState, type State } from "../config.js";
import { gitResult, hasChanges, listWorktrees, resolveCommit } from "../git.js";
import { acquireHomeLock } from "../mutation-lock.js";
import { asOutpostError, outpostError } from "../outpost-error.js";
import { fetchBranch } from "../repository-store.js";
import { removeEmptyDirectory } from "../store.js";
import { agentsPath } from "../workspace-agents.js";
import {
  deleteManifest,
  type Manifest,
  type Member,
  writeManifest,
} from "../workspace-manifest.js";
import {
  inspectWorkspace,
  type MemberInspection,
  type WorkspaceInspection,
} from "./workspace-status.js";

export type RemoveRequest = {
  ticket: string;
  dryRun: boolean;
  /** Discard uncommitted, untracked and ignored files and a modified AGENTS.md. */
  force: boolean;
  /** Skip fetching targets; every branch is then kept unless explicitly discarded. */
  offline: boolean;
  /** Approved branch deletions, by member id, valid only while the branch is at this commit. */
  discard: ReadonlyMap<string, string>;
};

export type BranchOutcome = "deleted" | "would-delete" | "verify-on-removal" | "kept" | "missing";

export type BranchReason =
  | "merged"
  | "approved"
  | "not-merged"
  | "offline"
  | "fetch-failed"
  | "target-missing"
  | "checked-out"
  | "approval-stale"
  | "pending";

export type RemoveBlocker = {
  member: string | null;
  code: "dirty" | "agents-modified" | "foreign" | "locked" | "unknown" | "unconfirmed";
  message: string;
};

type MemberReport = {
  id: string;
  path: string;
  store: string;
  worktree: "removed" | "would-remove" | "absent" | "kept";
  changes: MemberInspection["changes"];
  branch: {
    name: string;
    tip: string | null;
    base: string;
    outcome: BranchOutcome;
    reason?: BranchReason;
  };
};

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function parseDiscard(values: readonly string[]) {
  return Effect.gen(function* () {
    const discard = new Map<string, string>();
    for (const value of values) {
      const separator = value.lastIndexOf("=");
      const id = value.slice(0, separator);
      const commit = value.slice(separator + 1);
      if (separator <= 0 || !COMMIT.test(commit) || discard.has(id))
        return yield* Effect.fail(
          outpostError(
            "invalid-arguments",
            "--discard-branch takes <repo>=<full branch tip commit>, once per repository."
          )
        );
      discard.set(id, commit);
    }
    return discard;
  });
}

function changeSummary(changes: NonNullable<MemberInspection["changes"]>) {
  const parts = [
    ["staged", changes.staged],
    ["unstaged", changes.unstaged],
    ["untracked", changes.untracked],
    ["conflicted", changes.conflicted],
    ["ignored", changes.ignored],
  ].filter(([, count]) => (count as number) > 0);
  return parts.map(([label, count]) => `${count} ${label}`).join(", ");
}

/** What blocks removal. --force answers only dirty work; nothing answers the rest. */
function blockersOf(inspection: WorkspaceInspection, request: RemoveRequest) {
  const blockers: RemoveBlocker[] = [];
  for (const member of inspection.members) {
    const add = (code: RemoveBlocker["code"], message: string) =>
      blockers.push({ member: member.id, code, message });
    if (member.state === "pending") {
      const leftover = member.worktree !== "missing" || member.branchTip !== null;
      if (leftover) add("unconfirmed", member.blockers[0]?.message ?? "Unconfirmed member.");
      continue;
    }
    if (member.state !== "active") continue;
    if (member.worktree === "foreign" || member.worktree === "unknown")
      add(member.worktree, member.blockers[0]?.message ?? `${member.path} cannot be verified.`);
    else if (member.locked)
      add("locked", `${member.path} is locked with git worktree lock. Unlock it with Git first.`);
    else if (member.changes && hasChanges(member.changes) && !request.force)
      add(
        "dirty",
        `${member.path} has ${changeSummary(member.changes)} entries. Ignored files such as .env or build output are deleted too. Removing them needs --force after the user approves.`
      );
  }
  if (inspection.agents === "modified" && !request.force)
    blockers.push({
      member: null,
      code: "agents-modified",
      message: `${inspection.path}/AGENTS.md was changed after Outpost generated it. Removing it needs --force after the user approves.`,
    });
  return blockers;
}

type TargetCheck = { verified: true } | { verified: false; reason: BranchReason };

/** Proves the exact current tip is contained in the freshly fetched target branch. */
function verifyMerged(member: MemberInspection, target: TargetCheck, tip: string) {
  return Effect.gen(function* () {
    if (!target.verified) return target.reason;
    const result = yield* gitResult(member.store, [
      "merge-base",
      "--is-ancestor",
      tip,
      `refs/remotes/origin/${member.base.branch}`,
    ]);
    return result.exitCode === 0 ? ("merged" as const) : ("not-merged" as const);
  });
}

function checkedOutElsewhere(store: string, branch: string) {
  return listWorktrees(store).pipe(
    Effect.map((entries) => entries.some((entry) => entry.branch === `refs/heads/${branch}`))
  );
}

/** Deletes the branch only if it still points at `tip`; Git refuses the update otherwise. */
function disposeBranch(
  manifest: Manifest,
  member: MemberInspection,
  request: RemoveRequest,
  target: TargetCheck
) {
  return Effect.gen(function* () {
    const ref = `refs/heads/${manifest.branch}`;
    const tip = yield* resolveCommit(member.store, ref);
    const report = (outcome: BranchOutcome, reason?: BranchReason) => ({
      name: manifest.branch,
      tip,
      base: member.base.branch,
      outcome,
      ...(reason ? { reason } : {}),
    });
    if (tip === null) return report("missing");
    const approved = request.discard.get(member.id);
    const reason =
      approved === undefined
        ? yield* verifyMerged(member, target, tip)
        : approved === tip
          ? ("approved" as const)
          : ("approval-stale" as const);
    if (reason !== "merged" && reason !== "approved") return report("kept", reason);
    if (yield* checkedOutElsewhere(member.store, manifest.branch))
      return report("kept", "checked-out");
    const deleted = yield* gitResult(member.store, ["update-ref", "-d", ref, tip]);
    return deleted.exitCode === 0 ? report("deleted", reason) : report("kept", "approval-stale");
  });
}

function previewBranch(manifest: Manifest, member: MemberInspection, request: RemoveRequest) {
  const tip = member.branchTip;
  const approved = request.discard.get(member.id);
  const base = { name: manifest.branch, tip, base: member.base.branch };
  if (member.state === "pending")
    return { ...base, outcome: "kept" as const, reason: "pending" as const };
  if (tip === null) return { ...base, outcome: "missing" as const };
  if (approved !== undefined)
    return approved === tip
      ? { ...base, outcome: "would-delete" as const, reason: "approved" as const }
      : { ...base, outcome: "kept" as const, reason: "approval-stale" as const };
  if (request.offline) return { ...base, outcome: "kept" as const, reason: "offline" as const };
  return { ...base, outcome: "verify-on-removal" as const };
}

function leftoverEntries(folder: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(folder))) return [];
    return (yield* fs.readDirectory(folder)).sort().slice(0, 20);
  });
}

/**
 * Removes a ticket's worktrees and, where proven safe, its branches. Every member is checked
 * first, then rechecked under the lock. Branches are deleted only when merged into a target
 * fetched by this command, or explicitly approved at their exact tip. Others stay recorded.
 */
export function removeWorkspace(request: RemoveRequest) {
  return Effect.gen(function* () {
    const initial = yield* loadState();
    if (request.dryRun) {
      const inspection = yield* inspectWorkspace(initial, request.ticket);
      yield* validateDiscard(inspection, request);
      const blockers = blockersOf(inspection, request);
      return {
        ticket: inspection.manifest.ticket,
        path: inspection.path,
        dryRun: true,
        status: blockers.length > 0 ? ("blocked" as const) : ("preview" as const),
        blockers,
        members: inspection.members.map(
          (member): MemberReport => ({
            id: member.id,
            path: member.path,
            store: member.store,
            worktree:
              member.state === "active" && member.worktree !== "missing"
                ? "would-remove"
                : "absent",
            changes: member.changes,
            branch: previewBranch(inspection.manifest, member, request),
          })
        ),
        agents: inspection.agents,
        leftovers: [] as string[],
        manifest: "kept" as const,
      };
    }
    return yield* Effect.scoped(
      Effect.gen(function* () {
        yield* acquireHomeLock(initial.home, "remove");
        const state = yield* loadState();
        const inspection = yield* inspectWorkspace(state, request.ticket);
        yield* validateDiscard(inspection, request);
        const blockers = blockersOf(inspection, request);
        if (blockers.length > 0)
          return {
            ticket: inspection.manifest.ticket,
            path: inspection.path,
            dryRun: false,
            status: "blocked" as const,
            blockers,
            members: inspection.members.map(
              (member): MemberReport => ({
                id: member.id,
                path: member.path,
                store: member.store,
                worktree: member.state === "active" ? "kept" : "absent",
                changes: member.changes,
                branch: previewBranch(inspection.manifest, member, request),
              })
            ),
            agents: inspection.agents,
            leftovers: [] as string[],
            manifest: "kept" as const,
          };
        return yield* execute(state, inspection, request);
      })
    );
  }).pipe(Effect.mapError(asOutpostError("operation-failed")));
}

function validateDiscard(inspection: WorkspaceInspection, request: RemoveRequest) {
  for (const id of request.discard.keys())
    if (!inspection.members.some((member) => member.id === id))
      return Effect.fail(
        outpostError(
          "invalid-arguments",
          `--discard-branch names ${id}, which is not a member of ${inspection.manifest.ticket}.`
        )
      );
  return Effect.void;
}

function execute(state: State, inspection: WorkspaceInspection, request: RemoveRequest) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { manifest } = inspection;
    // Targets are fetched before any removal; failures keep branches, they do not abort.
    const targets = new Map<string, TargetCheck>();
    for (const member of inspection.members) {
      if (member.state === "pending" || request.offline || request.discard.has(member.id)) continue;
      if (member.branchTip === null) continue;
      const repo = yield* findRepository(state, member.id).pipe(Effect.option);
      if (Option.isNone(repo)) {
        targets.set(member.id, { verified: false, reason: "target-missing" });
        continue;
      }
      const fetched = yield* fetchBranch(member.store, repo.value, member.base.branch).pipe(
        Effect.as({ verified: true } as TargetCheck),
        Effect.catch((error) =>
          Effect.succeed<TargetCheck>({
            verified: false,
            reason: error.reason === "base-missing" ? "target-missing" : "fetch-failed",
          })
        )
      );
      targets.set(member.id, fetched);
    }
    let members: Member[] = [...manifest.members];
    const reports: MemberReport[] = [];
    const save = (next: Member[]) =>
      Effect.gen(function* () {
        members = next;
        // The last record is dropped only after ticket cleanup, below.
        if (next.length > 0) yield* writeManifest(state.home, { ...manifest, members: next });
      });
    let failure: string | undefined;
    for (const member of inspection.members) {
      const recorded = members.find((candidate) => candidate.id === member.id) as Member;
      const report: MemberReport = {
        id: member.id,
        path: member.path,
        store: member.store,
        worktree: "absent",
        changes: member.changes,
        branch: previewBranch(manifest, member, request),
      };
      reports.push(report);
      if (failure) {
        report.worktree = member.state === "active" ? "kept" : "absent";
        continue;
      }
      if (member.state === "pending") {
        // Reaching here proves nothing was created: no path and no branch.
        yield* save(members.filter((candidate) => candidate.id !== member.id));
        continue;
      }
      if (member.state === "active" && (member.registered || member.worktree === "present")) {
        const removed = yield* gitResult(member.store, [
          "worktree",
          "remove",
          ...(request.force ? ["--force"] : []),
          member.path,
        ]);
        if (removed.exitCode !== 0) {
          report.worktree = "kept";
          failure = `Removing ${member.path} failed: ${removed.stderr}`;
          continue;
        }
        report.worktree = member.worktree === "present" ? "removed" : "absent";
      }
      report.branch = yield* disposeBranch(
        manifest,
        member,
        request,
        targets.get(member.id) ?? { verified: false, reason: "offline" }
      );
      yield* save(
        report.branch.outcome === "kept"
          ? members.map((candidate) =>
              candidate.id === member.id ? { ...recorded, state: "retained" } : candidate
            )
          : members.filter((candidate) => candidate.id !== member.id)
      );
    }
    let leftovers: string[] = [];
    const worktreesLeft = members.some((member) => member.state !== "retained");
    if (!worktreesLeft && !failure) {
      if (inspection.agents !== "missing")
        yield* fs.remove(yield* agentsPath(inspection.path), { force: true });
      yield* removeEmptyDirectory(inspection.path).pipe(Effect.ignore);
      leftovers = yield* leftoverEntries(inspection.path);
    }
    if (members.length === 0 && !failure) yield* deleteManifest(state.home, manifest.ticket);
    return {
      ticket: manifest.ticket,
      path: inspection.path,
      dryRun: false,
      status: failure ? ("partial" as const) : ("removed" as const),
      blockers: failure ? [{ member: null, code: "unknown" as const, message: failure }] : [],
      members: reports,
      agents: inspection.agents,
      leftovers,
      manifest: members.length === 0 && !failure ? ("deleted" as const) : ("kept" as const),
    };
  });
}

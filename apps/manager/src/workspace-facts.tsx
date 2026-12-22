import { For } from "solid-js";
import type {
  BlockerCode,
  Changes,
  Data,
  MemberState,
  RemovedMember,
  StatusMember,
} from "../../cli/src/protocol.js";

export const plural = (count: number, noun: string) =>
  `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;

/** Member states as people say them. The persisted values stay as they are. */
export const STATE_LABEL: Record<MemberState, string | undefined> = {
  active: undefined,
  pending: "not finished",
  retained: "branch kept",
};

export type Fact = { text: string; tone?: "warn" };

/** Work that exists only in this checkout. Ignored files don't count: build output lives there. */
export function hasWork(changes: Changes | null) {
  return (
    !!changes && changes.staged + changes.unstaged + changes.untracked + changes.conflicted > 0
  );
}

/** What a member holds, as short phrases. A clean member has none. */
export function memberFacts(member: StatusMember): Fact[] {
  const facts: Fact[] = [];
  if (member.commits) facts.push({ text: plural(member.commits, "commit") });
  const changes = member.changes;
  if (!changes) return facts;
  if (changes.conflicted)
    facts.push({ text: plural(changes.conflicted, "conflict"), tone: "warn" });
  if (changes.staged)
    facts.push({ text: `${changes.staged.toLocaleString()} staged`, tone: "warn" });
  if (changes.unstaged)
    facts.push({ text: `${changes.unstaged.toLocaleString()} modified`, tone: "warn" });
  if (changes.untracked)
    facts.push({ text: `${changes.untracked.toLocaleString()} untracked`, tone: "warn" });
  if (changes.ignored) facts.push({ text: `${changes.ignored.toLocaleString()} ignored` });
  return facts;
}

/**
 * What stops Outpost from changing a member, and what to do about it. The daemon's own messages
 * are written for the CLI, with flags and store paths, so the manager words its own. Text in
 * backticks is a command.
 */
export function blockerText(
  code: BlockerCode | "changed" | "in-use",
  context: { branch: string; actual?: string | null; message: string }
) {
  switch (code) {
    case "locked":
      return "Git has this worktree locked. Run `git worktree unlock .` in its folder to unlock it.";
    case "foreign":
      return "This folder isn't the worktree Outpost created, so Outpost won't change it.";
    case "unconfirmed":
      return "Creating it didn't finish, so Outpost won't change it. Check its folder and branch with Git.";
    case "detached":
      return `Not on a branch. Keep any new commits on a branch, then switch back to ${context.branch}.`;
    case "wrong-branch":
      return `${context.actual ?? "Another branch"} is checked out instead of ${context.branch}. Switch back first.`;
    case "missing":
      return "The folder is missing. If you moved it, move it back.";
    case "unknown":
      return "Git's records don't match this folder, so Outpost won't change it.";
    // These messages are already plain: which repository changed, and how.
    case "untrusted":
    case "in-use":
    case "changed":
      return context.message;
    case "worktree-removed":
      return "";
  }
}

/** Blockers worth showing. A kept branch is a state, already shown as one. */
export const shownBlockers = (member: StatusMember) =>
  member.blockers.filter((blocker) => blocker.code !== "worktree-removed");

export type Attention = { tone: "warn" | "danger"; label: string };

/** One badge for a workspace, or nothing when it's clean. */
export function attention(status: Data<"status">): Attention | undefined {
  if (status.members.some((member) => shownBlockers(member).length))
    return { tone: "danger", label: "Needs attention" };
  if (status.agents === "modified" || status.members.some((member) => hasWork(member.changes)))
    return { tone: "warn", label: "Local changes" };
}

const KEPT_BECAUSE: Partial<Record<NonNullable<RemovedMember["branch"]["reason"]>, string>> = {
  "not-merged": "not merged into {base}",
  "fetch-failed": "couldn't fetch {base} to check",
  "target-missing": "{base} is gone from the remote",
  "checked-out": "it's checked out elsewhere",
  "approval-stale": "it changed after you chose to delete it",
  "symbolic-ref": "Git wouldn't delete it",
  offline: "not checked against {base}",
};

/** "Kept feat/X in a and b (not merged into main)." or nothing when every branch went. */
export function keptBranches(members: readonly RemovedMember[]) {
  const groups = new Map<string, string[]>();
  let branch = "";
  for (const member of members) {
    const { outcome, reason, base, name } = member.branch;
    if (outcome !== "kept" || reason === "pending") continue;
    branch = name;
    const why = (KEPT_BECAUSE[reason ?? "not-merged"] ?? "").replace("{base}", base);
    groups.set(why, [...(groups.get(why) ?? []), member.id]);
  }
  if (!groups.size) return "";
  const parts = [...groups].map(([why, ids]) => `${list(ids)}${why ? ` (${why})` : ""}`);
  return `Kept ${branch} in ${parts.join("; ")}.`;
}

export function list(items: readonly string[]) {
  if (items.length < 3) return items.join(" and ");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** Plain text in which backticks mark a command. */
export function Prose(props: { text: string }) {
  return (
    <For each={props.text.split("`")}>
      {(part, index) => (index() % 2 ? <code>{part}</code> : part)}
    </For>
  );
}

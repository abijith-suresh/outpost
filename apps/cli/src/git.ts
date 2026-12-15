import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { commandResult, gitCommand } from "./child-process.js";
import type { ErrorReason } from "./error-reasons.js";
import { outpostError } from "./outpost-error.js";

type GitOptions = {
  maxOutputBytes?: number;
  /** Extra variables for this Git child only, layered over the defaults of gitCommand. */
  env?: Readonly<Record<string, string>>;
};

/** Runs system Git in `cwd`. Nonzero exits are returned, never thrown. */
export function gitResult(cwd: string, args: ReadonlyArray<string>, options: GitOptions = {}) {
  const base = gitCommand("-C", cwd, ...args);
  const command =
    options.env && base._tag === "StandardCommand"
      ? ChildProcess.make(base.command, base.args, {
          ...base.options,
          env: { ...base.options.env, ...options.env },
        })
      : base;
  return commandResult(
    command,
    options.maxOutputBytes === undefined ? {} : { maxOutputBytes: options.maxOutputBytes }
  ).pipe(
    Effect.map((result) => ({
      exitCode: Number(result.exitCode),
      stdout: result.stdout.text,
      stdoutTruncated: result.stdout.truncated,
      stderr: result.stderr.text.trim().slice(0, 2000),
    })),
    Effect.mapError((error) =>
      outpostError("operation-failed", `git ${args[0] ?? ""} could not run: ${error.message}`)
    )
  );
}

/** Runs Git and returns stdout, failing with `reason` on a nonzero exit or truncated output. */
export function git(
  cwd: string,
  args: ReadonlyArray<string>,
  reason: ErrorReason = "operation-failed",
  options: GitOptions = {}
) {
  return gitResult(cwd, args, options).pipe(
    Effect.flatMap((result) =>
      result.exitCode !== 0
        ? Effect.fail(
            outpostError(
              reason,
              `git ${args.filter((arg) => !arg.startsWith("-c")).join(" ")} failed: ${result.stderr || `exit ${result.exitCode}`}`
            )
          )
        : result.stdoutTruncated
          ? Effect.fail(outpostError("operation-failed", `git ${args[0]} output was too large.`))
          : Effect.succeed(result.stdout)
    )
  );
}

export function gitSucceeds(cwd: string, args: ReadonlyArray<string>) {
  return gitResult(cwd, args).pipe(Effect.map((result) => result.exitCode === 0));
}

/** Resolves a ref to a commit, or null when it does not exist. */
export function resolveCommit(repo: string, ref: string) {
  return gitResult(repo, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${ref}^{commit}`,
  ]).pipe(Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : null)));
}

/**
 * Deletes refs/heads/<branch> only while it is a direct ref at exactly `tip`. A symbolic ref
 * is refused rather than dereferenced, so the delete can never reach another branch.
 */
export function deleteBranchAt(repo: string, branch: string, tip: string) {
  return Effect.gen(function* () {
    const ref = `refs/heads/${branch}`;
    const symbolic = yield* gitResult(repo, ["symbolic-ref", "--quiet", ref]);
    if (symbolic.exitCode === 0) return "symbolic" as const;
    const deleted = yield* gitResult(repo, ["update-ref", "--no-deref", "-d", ref, tip]);
    return deleted.exitCode === 0 ? ("deleted" as const) : ("moved" as const);
  });
}

export type WorktreeEntry = {
  path: string;
  head: string | null;
  branch: string | null;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
};

export function listWorktrees(store: string) {
  return git(store, ["worktree", "list", "--porcelain", "-z"], "invalid-state", {
    maxOutputBytes: 8 * 1024 * 1024,
  }).pipe(
    Effect.map((output) => {
      const entries: WorktreeEntry[] = [];
      let current: WorktreeEntry | undefined;
      for (const field of output.split("\0")) {
        if (field === "") {
          if (current) entries.push(current);
          current = undefined;
          continue;
        }
        const space = field.indexOf(" ");
        const key = space === -1 ? field : field.slice(0, space);
        const value = space === -1 ? "" : field.slice(space + 1);
        if (key === "worktree") {
          current = {
            path: value,
            head: null,
            branch: null,
            bare: false,
            locked: false,
            prunable: false,
          };
        } else if (current) {
          if (key === "HEAD") current.head = value;
          else if (key === "branch") current.branch = value;
          else if (key === "bare") current.bare = true;
          else if (key === "locked") current.locked = true;
          else if (key === "prunable") current.prunable = true;
        }
      }
      if (current) entries.push(current);
      return entries;
    })
  );
}

export type WorkingChanges = {
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
  ignored: number;
};

export type WorktreeStatus = {
  head: string | null;
  branch: string | null;
  changes: WorkingChanges;
};

/**
 * One porcelain status call. Options are explicit so user configuration cannot hide
 * untracked, ignored or submodule changes. Normal Git index refreshes may occur.
 */
export function readWorktreeStatus(worktree: string) {
  return git(
    worktree,
    [
      "status",
      "--porcelain=v2",
      "--branch",
      "-z",
      "--untracked-files=normal",
      "--ignored=matching",
      "--ignore-submodules=none",
    ],
    "invalid-state",
    { maxOutputBytes: 16 * 1024 * 1024 }
  ).pipe(
    Effect.map((output): WorktreeStatus => {
      const changes = { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, ignored: 0 };
      let head: string | null = null;
      let branch: string | null = null;
      const fields = output.split("\0");
      for (let index = 0; index < fields.length; index++) {
        const field = fields[index] as string;
        if (field.startsWith("# branch.oid ")) {
          const value = field.slice(13);
          head = value === "(initial)" ? null : value;
        } else if (field.startsWith("# branch.head ")) {
          const value = field.slice(14);
          branch = value === "(detached)" ? null : value;
        } else if (field.startsWith("1 ") || field.startsWith("2 ")) {
          if (field[2] !== ".") changes.staged++;
          if (field[3] !== ".") changes.unstaged++;
          // Renames and copies carry their original path in the next field.
          if (field.startsWith("2 ")) index++;
        } else if (field.startsWith("u ")) changes.conflicted++;
        else if (field.startsWith("? ")) changes.untracked++;
        else if (field.startsWith("! ")) changes.ignored++;
      }
      return { head, branch, changes };
    })
  );
}

export function hasChanges(changes: WorkingChanges) {
  return (
    changes.staged + changes.unstaged + changes.untracked + changes.conflicted + changes.ignored > 0
  );
}

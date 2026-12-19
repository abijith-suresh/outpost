import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type { Changes } from "../protocol.js";
import { commandResult, gitCommand } from "./child-process.js";
import { COMMIT_HASH } from "./names.js";
import { outpostError } from "./outpost-error.js";

type GitOptions = {
  maxOutputBytes?: number;
  /** Extra variables for this Git child only, layered over the defaults of gitCommand. */
  env?: Readonly<Record<string, string>>;
};

/** Runs system Git in `cwd`. Nonzero exits are returned, never thrown. */
export function gitResult(cwd: string, args: ReadonlyArray<string>, options: GitOptions = {}) {
  return commandResult(gitCommand("-C", cwd, ...args), options).pipe(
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
  reason: Parameters<typeof outpostError>[0] = "operation-failed",
  options: GitOptions = {}
) {
  return Effect.gen(function* () {
    const result = yield* gitResult(cwd, args, options);
    if (result.exitCode !== 0)
      return yield* Effect.fail(
        outpostError(
          reason,
          `git ${args.join(" ")} failed: ${result.stderr || `exit ${result.exitCode}`}`
        )
      );
    if (result.stdoutTruncated)
      return yield* Effect.fail(
        outpostError("operation-failed", `git ${args[0]} output was too large.`)
      );
    return result.stdout;
  });
}

/**
 * A cancelled request still waits for this step, because killing Git halfway through a checkout
 * leaves state nobody can prove is ours. The step's own Git timeout still applies.
 */
export function finishOnceStarted<A, E, R>(step: Effect.Effect<A, E, R>) {
  return step.pipe(Effect.forkDetach, Effect.flatMap(Fiber.join), Effect.uninterruptible);
}

export function resolveCommit(repo: string, ref: string) {
  return Effect.gen(function* () {
    const result = yield* gitResult(repo, [
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      `${ref}^{commit}`,
    ]);
    if (result.exitCode === 1) return null;
    const commit = result.stdout.trim();
    if (result.exitCode !== 0 || result.stdoutTruncated || !COMMIT_HASH.test(commit))
      return yield* Effect.fail(outpostError("invalid-state", `Cannot resolve ${ref} in ${repo}.`));
    return commit;
  });
}

/**
 * Deletes refs/heads/<branch> only while it is a direct ref at exactly `tip`. A symbolic ref
 * is refused rather than dereferenced, so the delete can never reach another branch.
 */
export function deleteBranchAt(repo: string, branch: string, tip: string) {
  return Effect.gen(function* () {
    const ref = `refs/heads/${branch}`;
    if ((yield* listWorktrees(repo)).some((entry) => entry.branch === ref))
      return "checked-out" as const;
    const symbolic = yield* gitResult(repo, ["symbolic-ref", "--quiet", ref]);
    if (symbolic.exitCode !== 1) return "symbolic-ref" as const;
    const deleted = yield* gitResult(repo, ["update-ref", "--no-deref", "-d", ref, tip]);
    return deleted.exitCode === 0 ? ("deleted" as const) : ("approval-stale" as const);
  });
}

export function listWorktrees(store: string) {
  // Registration and locks must come from the same bare directory as the ownership proof.
  return git(store, ["--git-dir=.", "worktree", "list", "--porcelain", "-z"], "invalid-state", {
    maxOutputBytes: 8 * 1024 * 1024,
  }).pipe(
    Effect.map((output) =>
      output
        .split("\0\0")
        .filter(Boolean)
        .map((record) => {
          const fields = record.split("\0");
          const value = (prefix: string) =>
            fields.find((field) => field.startsWith(prefix))?.slice(prefix.length);
          return {
            path: value("worktree ") ?? "",
            head: value("HEAD "),
            branch: value("branch "),
            locked: fields.some((field) => field === "locked" || field.startsWith("locked ")),
          };
        })
    )
  );
}

/**
 * One porcelain status call. Options are explicit so user configuration cannot hide
 * untracked, ignored or submodule changes. Avoid index refresh writes during inspection.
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
    { maxOutputBytes: 16 * 1024 * 1024, env: { GIT_OPTIONAL_LOCKS: "0" } }
  ).pipe(
    Effect.map((output) => {
      const changes: Changes = { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, ignored: 0 };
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

export function hasChanges(changes: Changes) {
  return Object.values(changes).some((count) => count > 0);
}

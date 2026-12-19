import * as Effect from "effect/Effect";
import type { Changes } from "../protocol.js";
import { type GitOptions, runGit } from "./child-process.js";
import { COMMIT_HASH } from "./names.js";
import { outpostError } from "./outpost-error.js";

// An insteadOf rewrite can add credentials to a URL that was safe at registration.
function redact(text: string) {
  return text.replace(/:\/\/[^\s/]+@/g, "://");
}

// Pin discovery so checks and changes always reach the same store.
export const inStore = ["--git-dir=."];

const commandName = (args: ReadonlyArray<string>) => args.find((arg) => /^[a-z][a-z-]*$/.test(arg));

export function gitResult(cwd: string, args: ReadonlyArray<string>, options: GitOptions = {}) {
  return runGit(["-C", cwd, ...args], options).pipe(
    Effect.map((result) => ({
      exitCode: Number(result.exitCode),
      stdout: result.stdout.text,
      stdoutTruncated: result.stdout.truncated,
      // A truncated URL may end before the @ that identifies its credentials.
      stderr: result.stderr.truncated
        ? "Git stderr exceeded the output limit."
        : redact(result.stderr.text).trim().slice(0, 2000),
    })),
    Effect.mapError((error) =>
      outpostError(
        "operation-failed",
        `git ${commandName(args)} could not run: ${redact(error.message)}`
      )
    )
  );
}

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
          `git ${commandName(args)} failed (exit status ${result.exitCode}): ${result.stderr}`
        )
      );
    if (result.stdoutTruncated)
      return yield* Effect.fail(
        outpostError("operation-failed", `git ${commandName(args)} exceeded the output limit.`)
      );
    return result.stdout;
  });
}

/** Reads a branch tip even when its object is missing, so damage never looks like absence. */
export function readRefTip(store: string, ref: string) {
  return Effect.gen(function* () {
    const result = yield* gitResult(store, [
      ...inStore,
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      ref,
    ]);
    if (result.exitCode === 1) return null;
    const commit = result.stdout.trim();
    if (result.exitCode !== 0 || result.stdoutTruncated || !COMMIT_HASH.test(commit))
      return yield* Effect.fail(
        outpostError("invalid-state", `Cannot resolve ${ref} in ${store}.`)
      );
    return commit;
  });
}

// Dereferencing a symbolic ref could delete a different branch, even at the same tip.
export function deleteBranchAt(store: string, branch: string, tip: string) {
  return Effect.gen(function* () {
    const ref = `refs/heads/${branch}`;
    if ((yield* listWorktrees(store)).some((entry) => entry.branch === ref))
      return "checked-out" as const;
    const symbolic = yield* gitResult(store, [...inStore, "symbolic-ref", "--quiet", ref]);
    if (symbolic.exitCode !== 1) return "symbolic-ref" as const;
    const deleted = yield* gitResult(store, [
      ...inStore,
      "update-ref",
      "--no-deref",
      "-d",
      ref,
      tip,
    ]);
    if (deleted.exitCode !== 0) return "approval-stale" as const;
    // A later branch with this name must not inherit an upstream. Most branches have no section.
    yield* gitResult(store, [
      ...inStore,
      "config",
      "--local",
      "--remove-section",
      `branch.${branch}`,
    ]);
    return "deleted" as const;
  });
}

export function listWorktrees(store: string) {
  return git(store, [...inStore, "worktree", "list", "--porcelain", "-z"], "invalid-state", {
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

// User settings must not hide changes or refresh the index.
export function readWorktreeStatus(worktree: string) {
  const read = (args: string[], keep?: RegExp) =>
    git(worktree, args, "invalid-state", {
      keep,
      maxOutputBytes: 16 * 1024 * 1024,
      env: { GIT_OPTIONAL_LOCKS: "0" },
    });
  return Effect.all(
    [
      read([
        "-c",
        "core.fsmonitor=false",
        // Sparse checkout handling reveals edits under skip-worktree.
        "-c",
        "core.sparseCheckout=true",
        "status",
        "--porcelain=v2",
        "--branch",
        "-z",
        "--untracked-files=normal",
        "--ignored=matching",
        "--ignore-submodules=none",
      ]),
      // A lowercase tag marks an assume-unchanged file. Git will not say whether it was edited.
      read(["ls-files", "-v", "-z"], /^[a-z] /),
    ],
    { concurrency: "unbounded" }
  ).pipe(
    Effect.map(([output, assumed]) => {
      const changes: Changes = { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, ignored: 0 };
      changes.unstaged = assumed.split("\0").length - 1;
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

import * as Effect from "effect/Effect";
import type { ChangedFiles, Changes } from "../protocol.js";
import { type GitOptions, runGit } from "./child-process.js";
import { COMMIT_HASH } from "./names.js";
import { outpostError } from "./outpost-error.js";

// An insteadOf rewrite can add credentials to a URL that was safe at registration.
function redact(text: string) {
  return text.replace(/:\/\/[^\s/]+@/g, "://");
}

/**
 * Git's error output as one line: the first fatal or error line, after the first line when that
 * says something else (a hook's own message, say).
 */
export function gitReason(stderr: string) {
  const clean = (line: string) => line.replace(/^(?:fatal|error):\s*/, "").replace(/\.$/, "");
  const lines = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("hint:"));
  const error = lines.find((line) => /^(?:fatal|error):/.test(line));
  const first = lines[0];
  if (!first) return "Git gave no reason";
  const reason = error && error !== first ? `${clean(first)} (${clean(error)})` : clean(first);
  return reason.slice(0, 300);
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
        outpostError(reason, `git ${commandName(args)} failed: ${gitReason(result.stderr)}.`)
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
const readClean = (worktree: string, args: string[], keep?: RegExp) =>
  git(worktree, args, "invalid-state", {
    keep,
    maxOutputBytes: 16 * 1024 * 1024,
    env: { GIT_OPTIONAL_LOCKS: "0" },
  });

const status = [
  "-c",
  "core.fsmonitor=false",
  // Sparse checkout handling reveals edits under skip-worktree.
  "-c",
  "core.sparseCheckout=true",
  "status",
  "-z",
  "--ignore-submodules=none",
];

// A lowercase tag marks an assume-unchanged file. Git will not say whether it was edited.
const readAssumed = (worktree: string) => readClean(worktree, ["ls-files", "-v", "-z"], /^[a-z] /);

/**
 * Every changed and untracked path, each with its status code, and every assume-unchanged path.
 * Unlike readWorktreeStatus, it lists files inside untracked folders and skips ignored files.
 */
export function listChangedPaths(worktree: string) {
  return Effect.all(
    [
      readClean(worktree, [...status, "--porcelain=v1", "--untracked-files=all"]),
      readAssumed(worktree),
    ],
    { concurrency: "unbounded" }
  ).pipe(
    Effect.map(([output, assumed]) => {
      const entries: Array<{ code: string; path: string }> = [];
      const fields = output.split("\0");
      for (let index = 0; index < fields.length; index++) {
        const field = fields[index] as string;
        if (!field) continue;
        const code = field.slice(0, 2);
        entries.push({ code, path: field.slice(3) });
        // Renames and copies carry their original path in the next field.
        if (/[RC]/.test(code)) index++;
      }
      for (const record of assumed.split("\0").slice(0, -1))
        entries.push({ code: record.slice(0, 1), path: record.slice(2) });
      return entries;
    })
  );
}

export function readWorktreeStatus(worktree: string) {
  return Effect.all(
    [
      readClean(worktree, [
        ...status,
        "--porcelain=v2",
        "--branch",
        "--untracked-files=normal",
        "--ignored=matching",
      ]),
      readAssumed(worktree),
    ],
    { concurrency: "unbounded" }
  ).pipe(
    Effect.map(([output, assumed]) => {
      const changes: Changes = { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, ignored: 0 };
      const files: ChangedFiles = {
        modified: [],
        untracked: [],
        modifiedCount: 0,
        untrackedCount: 0,
        ignoredCount: 0,
        submodules: false,
      };
      // Paths may contain spaces, so a path is everything after the fixed fields.
      const note = (kind: "modified" | "untracked", field: string, fixed: number) => {
        files[`${kind}Count`]++;
        if (files[kind].length < 20)
          (files[kind] as string[]).push(field.split(" ").slice(fixed).join(" "));
      };
      for (const record of assumed.split("\0").slice(0, -1)) {
        changes.unstaged++;
        note("modified", record, 1);
      }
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
          note("modified", field, field.startsWith("1 ") ? 8 : 9);
          // Renames and copies carry their original path in the next field.
          if (field.startsWith("2 ")) index++;
        } else if (field.startsWith("u ")) {
          changes.conflicted++;
          note("modified", field, 10);
        } else if (field.startsWith("? ")) {
          changes.untracked++;
          note("untracked", field, 1);
        } else if (field.startsWith("! ")) {
          changes.ignored++;
          files.ignoredCount++;
        }
      }
      return { head, branch, changes, files };
    })
  );
}

export function hasChanges(changes: Changes) {
  return Object.values(changes).some((count) => count > 0);
}

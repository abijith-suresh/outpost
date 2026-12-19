import path from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { outpostError } from "./outpost-error.js";
import { resolveCanonicalPath } from "./path-safety.js";

const budgets = {
  gitdir: 260 - 40, // Git's explicit GIT_DIR startup guard counts UTF-8 bytes.
  cwd: 260 - 2, // Trailing separator and NUL, in UTF-16 code units.
  "administrative-directory": 260 - 17, // /config.worktree and NUL, before core.longpaths.
};
type WindowsGitPathKind = keyof typeof budgets;

/** Pure metrics also exercise native Windows syntax and Unicode on non-Windows CI. */
export function validateWindowsGitPathLength(value: string, kind: WindowsGitPathKind) {
  const bytes = kind === "gitdir";
  const count = bytes ? Buffer.byteLength(value, "utf8") : value.length;
  const budget = budgets[kind];
  const unit = bytes ? "UTF-8 bytes" : "UTF-16 code units";
  return count <= budget
    ? Effect.void
    : Effect.fail(
        outpostError(
          "invalid-arguments",
          `Windows Git ${kind} path exceeds the supported budget: ${value} (${count} ${unit}; maximum ${budget}). Choose a shorter user-owned root before retrying. Existing paths and state are preserved.`,
          "Run from a shorter user-owned current directory, or choose a shorter user-owned Outpost home for new repositories or worktreesRoot for future workspaces. Preserve the original home and paths to inspect existing work; Outpost does not move them."
        )
      );
}

export function validateWindowsGitPath(
  value: string,
  kind: WindowsGitPathKind,
  platform: NodeJS.Platform = process.platform
) {
  if (platform !== "win32") return Effect.void;
  return Effect.gen(function* () {
    const literal = path.resolve(value);
    const canonical = yield* resolveCanonicalPath(literal);
    // An explicit argument can exceed the budget even when its junction target fits.
    for (const spelling of new Set([canonical, literal, value]))
      yield* validateWindowsGitPathLength(spelling, kind);
  });
}

/** Creation/removal children export the checkout's .git path, not its resolved admin directory. */
export function validateWindowsCheckout(
  value: string,
  platform: NodeJS.Platform = process.platform
) {
  if (platform !== "win32") return Effect.void;
  return Effect.gen(function* () {
    yield* validateWindowsGitPath(value, "cwd", platform);
    yield* validateWindowsGitPath(path.join(value, ".git"), "gitdir", platform);
  });
}

/** Git v2.56.0.windows.2 refs.c check_or_sanitize_refname(), for one portable filename component.
 * Replacement/removal cannot expand it; the single '@' special case adds '-/'.
 */
export function sanitizedWorktreeName(name: string): string {
  if (name === "@") return "-/@";
  let sanitized = Array.from(name, (character) => {
    const code = character.codePointAt(0) ?? 0;
    return code <= 32 || code === 127 || "~^:?*[\\".includes(character) ? "-" : character;
  })
    .join("")
    .replace(/\.{2,}/g, ".")
    .replace(/@\{/g, "@-");
  if (sanitized.startsWith(".")) sanitized = `-${sanitized.slice(1)}`;
  while (sanitized.endsWith(".lock")) sanitized = sanitized.slice(0, -5);
  return sanitized;
}

/** builtin/worktree.c add_worktree() tries basename, basename1, basename2, ... . With K entries
 * in its parent, one of the first K+1 candidates is free. Count all entries, including
 * files/case aliases; home locking excludes cooperating Outpost writers.
 */
export function administrativeNameBudget(name: string, existingEntries: number) {
  return `${sanitizedWorktreeName(name)}${"9".repeat(String(existingEntries + 1).length)}`;
}

// Git and mkdtemp choose a free leaf. An occupied example may link to a shorter directory.
function validateNewPath(parent: string, name: string, kind: WindowsGitPathKind) {
  return Effect.gen(function* () {
    const canonical = yield* resolveCanonicalPath(parent);
    yield* validateWindowsGitPathLength(path.join(canonical, name), kind);
    yield* validateWindowsGitPathLength(path.resolve(parent, name), kind);
  });
}

export function validateWindowsWorktreePlan(
  managed: string,
  checkout: string,
  platform: NodeJS.Platform = process.platform
) {
  if (platform !== "win32") return Effect.void;
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* validateWindowsGitPath(managed, "gitdir", platform);
    // A new store's temporary sibling uses six ASCII bytes, one more than a.git.
    if (path.basename(managed).length < 6 && !(yield* fs.exists(managed)))
      yield* validateNewPath(path.dirname(managed), "XXXXXX", "gitdir");
    yield* validateWindowsCheckout(checkout, platform);
    const adminRoot = path.join(managed, "worktrees");
    const parent = path.dirname(
      path.join(adminRoot, sanitizedWorktreeName(path.basename(checkout)))
    );
    const entries = (yield* fs.exists(parent)) ? yield* fs.readDirectory(parent) : [];
    const name = administrativeNameBudget(path.basename(checkout), entries.length);
    yield* validateNewPath(parent, path.basename(name), "administrative-directory");
  });
}

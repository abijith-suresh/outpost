import path from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { outpostError } from "./outpost-error.js";

export function containsAsciiControlCharacter(value: string) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function getCanonicalPortablePathKey(value: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const canonical = yield* fs.realPath(value).pipe(Effect.orElseSucceed(() => value));
    return path
      .resolve(canonical)
      .split(/[\\/]/)
      .map((segment) => segment.replace(/[ .]+$/g, "").toLowerCase())
      .join("/");
  });
}

/** Reserve generated workspace guidance even on case-insensitive or aliased filesystems. */
export function validateWorktreeGuidancePath(workspaceDirectory: string, worktreePath: string) {
  return Effect.gen(function* () {
    const candidate = yield* getCanonicalPortablePathKey(worktreePath);
    const reserved = yield* getCanonicalPortablePathKey(path.join(workspaceDirectory, "AGENTS.md"));
    if (candidate === reserved)
      return yield* Effect.fail(
        outpostError(
          "invalid-state",
          `Worktree collides with reserved generated path AGENTS.md: ${worktreePath}`
        )
      );
  });
}

/** Resolve existing ancestors too, so a missing child cannot hide a junction or symlink. */
export function resolveCanonicalPath(value: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const suffix: string[] = [];
    let ancestor = path.resolve(value);
    while (!(yield* fs.exists(ancestor))) {
      const parent = path.dirname(ancestor);
      if (parent === ancestor) break;
      suffix.unshift(path.basename(ancestor));
      ancestor = parent;
    }
    return path.resolve(yield* fs.realPath(ancestor), ...suffix);
  });
}

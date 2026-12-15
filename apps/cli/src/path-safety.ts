import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { reasonDetails } from "./error-reasons.js";
import { OutpostError } from "./outpost-error.js";

export function containsAsciiControlCharacter(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0);

    if (codePoint !== undefined && (codePoint <= 0x1f || codePoint === 0x7f)) {
      return true;
    }
  }

  return false;
}

function getPortablePathKey(value: string): Effect.Effect<string, never, Path.Path> {
  return Effect.gen(function* () {
    const path = yield* Path.Path;
    return path
      .resolve(value)
      .split(/[\\/]/)
      .map((segment) => segment.replace(/[ .]+$/g, "").toLowerCase())
      .join("/");
  });
}

export function getCanonicalPortablePathKey(
  value: string
): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const canonicalPath = yield* fs.realPath(value).pipe(Effect.orElseSucceed(() => value));

    return yield* getPortablePathKey(canonicalPath);
  });
}

/** Reserve generated workspace guidance even on case-insensitive or aliased filesystems. */
export function validateWorktreeGuidancePath(workspaceDirectory: string, worktreePath: string) {
  return Effect.gen(function* () {
    const path = yield* Path.Path;
    const candidate = yield* getCanonicalPortablePathKey(worktreePath);
    const reserved = yield* getCanonicalPortablePathKey(path.join(workspaceDirectory, "AGENTS.md"));
    if (candidate === reserved)
      return yield* Effect.fail(
        new OutpostError({
          ...reasonDetails("invalid-state"),
          message: `Worktree collides with reserved generated path AGENTS.md: ${worktreePath}`,
        })
      );
  });
}

/** Resolve existing ancestors too, so a missing child cannot hide a junction or symlink. */
export function resolveCanonicalPath(value: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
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

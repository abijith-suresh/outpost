import { hostname } from "node:os";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { asOutpostError, outpostError } from "./outpost-error.js";

export const LOCK_FILE = ".mutation.lock";

/**
 * Every Outpost mutation in one home is serialized by this lock. It is released when the
 * enclosing scope closes, including on failure and interruption. It is never reaped by age.
 */
export function acquireHomeLock(home: string, operation: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(home, { recursive: true }).pipe(Effect.mapError(asOutpostError()));
    const lockPath = path.join(home, LOCK_FILE);
    const contents = `${JSON.stringify({
      operation,
      pid: process.pid,
      hostname: hostname(),
      startedAt: new Date().toISOString(),
    })}\n`;
    yield* Effect.acquireRelease(
      fs
        .writeFileString(lockPath, contents, { flag: "wx" })
        .pipe(
          Effect.mapError((error) =>
            error.reason._tag === "AlreadyExists"
              ? outpostError(
                  "lock-held",
                  `Another Outpost operation holds ${lockPath}. Retry after it finishes.`
                )
              : outpostError("operation-failed", `Failed to acquire ${lockPath}: ${error.message}`)
          )
        ),
      () =>
        Effect.gen(function* () {
          if ((yield* fs.readFileString(lockPath)) === contents) yield* fs.remove(lockPath);
        }).pipe(Effect.ignore)
    );
  });
}

/** Read-only report of a held lock for doctor. Never grants permission to remove it. */
export function inspectHomeLock(home: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const lockPath = path.join(home, LOCK_FILE);
    if (!(yield* fs.exists(lockPath))) return null;
    const text = yield* fs.readFileString(lockPath);
    return { path: lockPath, owner: text.trim().slice(0, 1024) };
  }).pipe(Effect.orElseSucceed(() => null));
}

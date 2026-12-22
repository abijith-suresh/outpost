import { hostname } from "node:os";
import path from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { outpostError } from "./outpost-error.js";

const LOCK_FILE = ".mutation.lock";

// The daemon queue cannot exclude another process. A lock's age cannot prove it is stale.
export function acquireHomeLock(home: string, operation: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const lockPath = path.join(home, LOCK_FILE);
    const contents = `${JSON.stringify({
      operation,
      pid: process.pid,
      hostname: hostname(),
      startedAt: new Date().toISOString(),
    })}\n`;
    const held = Effect.gen(function* () {
      const owner = yield* fs.readFileString(lockPath).pipe(
        Effect.flatMap((text) =>
          Effect.try(() => {
            const parsed: unknown = JSON.parse(text);
            return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
              ? (parsed as { operation?: unknown; startedAt?: unknown })
              : {};
          })
        ),
        Effect.orElseSucceed(() => ({}) as { operation?: unknown; startedAt?: unknown })
      );
      const detail =
        typeof owner.operation === "string" && typeof owner.startedAt === "string"
          ? ` (${owner.operation}, started ${owner.startedAt})`
          : "";
      return outpostError(
        "lock-held",
        `Another Outpost operation is running${detail}.`,
        `Wait for it to finish. If Outpost crashed, check outpost doctor, then delete ${lockPath}.`
      );
    });
    yield* Effect.acquireRelease(
      fs
        .writeFileString(lockPath, contents, { flag: "wx" })
        .pipe(
          Effect.catch((error) =>
            error.reason._tag === "AlreadyExists"
              ? Effect.flatMap(held, Effect.fail)
              : Effect.fail(
                  outpostError("operation-failed", `Couldn't create ${lockPath}: ${error.message}`)
                )
          )
        ),
      () =>
        Effect.gen(function* () {
          if ((yield* fs.readFileString(lockPath)) === contents) yield* fs.remove(lockPath);
        }).pipe(Effect.ignore)
    );
  });
}

export function inspectHomeLock(home: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const lockPath = path.join(home, LOCK_FILE);
    const text = yield* fs.readFileString(lockPath);
    return { path: lockPath, owner: text.trim().slice(0, 1024) };
  }).pipe(Effect.orElseSucceed(() => null));
}

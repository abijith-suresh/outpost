import { randomUUID } from "node:crypto";
import { rmdir } from "node:fs/promises";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as Schema from "effect/Schema";

export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  message: Schema.String,
}) {}

export function writeTextFileAtomic(
  filePath: string,
  contents: string
): Effect.Effect<void, PlatformError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const temporaryPath = path.join(
      path.dirname(filePath),
      `.${path.basename(filePath)}.${randomUUID()}.tmp`
    );

    yield* fs.writeFileString(temporaryPath, contents).pipe(
      Effect.andThen(fs.rename(temporaryPath, filePath)),
      Effect.onExit((exit) =>
        Exit.isFailure(exit)
          ? fs.remove(temporaryPath, { force: true }).pipe(Effect.ignore)
          : Effect.void
      )
    );
  });
}

export function writeJsonFileAtomic(
  filePath: string,
  value: object
): Effect.Effect<void, PlatformError, FileSystem.FileSystem | Path.Path> {
  return writeTextFileAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

/** Removes a directory only if it is empty. Never recursive. */
export function removeEmptyDirectory(directory: string) {
  return Effect.tryPromise({
    try: () => rmdir(directory),
    catch: (error) =>
      new StoreError({ message: `Could not remove ${directory}: ${String(error)}` }),
  });
}

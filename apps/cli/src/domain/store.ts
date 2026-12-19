import { randomUUID } from "node:crypto";
import { rmdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

export function writeJsonFileAtomic(file: string, value: object) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const temporary = join(dirname(file), `.${basename(file)}.${randomUUID()}.tmp`);
    yield* fs.writeFileString(temporary, `${JSON.stringify(value, null, 2)}\n`).pipe(
      Effect.andThen(fs.rename(temporary, file)),
      Effect.onError(() => fs.remove(temporary, { force: true }).pipe(Effect.ignore))
    );
  });
}

/** A nonempty directory belongs to the user. Never recurse. */
export function removeEmptyDirectory(directory: string) {
  return Effect.tryPromise(() => rmdir(directory)).pipe(Effect.ignore);
}

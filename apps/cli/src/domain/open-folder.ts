import { readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";

async function find(folder: string): Promise<string | undefined> {
  try {
    // Renaming a folder to itself changes nothing, but Windows checks that it could be moved.
    await rename(folder, folder);
    return;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EBUSY") return folder;
    // EPERM means something below is open. Editors watch files in a way that allows deleting them.
    if (code !== "EPERM") return;
  }
  for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
    const found = entry.isDirectory() && (await find(join(folder, entry.name)));
    if (found) return found;
  }
}

/**
 * A folder at or below `root` that Windows won't delete because it is a running program's
 * working directory. Git would delete everything around it and forget the worktree.
 */
export function findOpenFolder(root: string) {
  return process.platform === "win32"
    ? Effect.promise(() => find(root))
    : Effect.succeed(undefined);
}

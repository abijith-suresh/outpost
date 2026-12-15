import { createHash } from "node:crypto";
import { type Dirent, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type CliBuildInfo = {
  version: string;
  buildId: string;
};

let cached: CliBuildInfo | undefined;

/** Every compiled `.js` file below `root/dist`, in sorted relative-path order. */
function distJsFiles(root: string): string[] {
  const files: string[] = [];
  const visit = (dir: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() && entry.name.endsWith(".js")) files.push(full);
    }
  };
  visit(path.join(root, "dist"));
  return files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Computes the package version and build fingerprint from the installed CLI files.
 * The fingerprint covers every compiled JS file, so a rebuilt checkout can never
 * match a stale daemon. Computed once per process, on first use.
 */
export function getCliBuildInfo(): CliBuildInfo {
  if (cached) return cached;
  const packageRoot = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
  const pkgRaw = readFileSync(path.join(packageRoot, "package.json"), "utf8");
  const { version } = JSON.parse(pkgRaw) as { version: string };
  const hash = createHash("sha256").update(version).update("\0").update(packageRoot);
  for (const file of distJsFiles(packageRoot)) {
    try {
      hash
        .update("\0")
        .update(path.relative(packageRoot, file).split(path.sep).join("/"))
        .update("\0")
        .update(readFileSync(file));
    } catch {
      // Allow tests running from src/ before a full dist build.
    }
  }
  cached = { version, buildId: hash.digest("hex").slice(0, 16) };
  return cached;
}

import { createHash } from "node:crypto";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CLI_VERSION } from "./version.js";

export type CliBuildInfo = { version: string; buildId: string };

let cached: CliBuildInfo | undefined;

/**
 * The version plus a fingerprint of this installation, so a rebuilt or reinstalled CLI never
 * talks to a background process started from other code. A build rewrites the compiled files
 * and a published install carries its own version, so file sizes and modification times
 * identify the code without reading it; the package root keeps two checkouts apart. Throws
 * when the compiled files change underfoot.
 */
export function getCliBuildInfo(): CliBuildInfo {
  if (cached) return cached;
  const root = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
  const dist = path.join(root, "dist");
  const files = existsSync(dist)
    ? readdirSync(dist, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
        .map((entry) => path.join(entry.parentPath, entry.name))
        .sort()
    : [];
  const hash = createHash("sha256").update(`${CLI_VERSION}\0${root}`);
  for (const file of files) {
    const { size, mtimeMs } = statSync(file);
    hash.update(`\0${path.relative(root, file)}\0${size}\0${mtimeMs}`);
  }
  cached = { version: CLI_VERSION, buildId: hash.digest("hex").slice(0, 16) };
  return cached;
}

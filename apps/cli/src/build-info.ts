import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type CliBuildInfo = {
  version: string;
  buildId: string;
};

const BUILD_FILES = [
  "dist/cli.js",
  "dist/entry.js",
  "dist/program.js",
  "dist/manager/serve.js",
  "dist/manager/server.js",
] as const;

/** Computes the package version and build fingerprint from the installed CLI files. */
export function getCliBuildInfo(): CliBuildInfo {
  const packageRoot = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
  const pkgRaw = readFileSync(path.join(packageRoot, "package.json"), "utf8");
  const { version } = JSON.parse(pkgRaw) as { version: string };
  const hash = createHash("sha256").update(version).update("\0").update(packageRoot);
  for (const rel of BUILD_FILES) {
    try {
      hash
        .update("\0")
        .update(rel)
        .update("\0")
        .update(readFileSync(path.join(packageRoot, rel)));
    } catch {
      // Allow tests running from src/ before a full dist build.
    }
  }
  return { version, buildId: hash.digest("hex").slice(0, 16) };
}

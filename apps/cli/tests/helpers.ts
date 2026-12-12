import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, expect, vi } from "vitest";
import type { RepoRecord } from "../src/config.js";
import { runCli } from "../src/index.ts";
import { encodeManagedPathSegment, getFileManagedPathSegments } from "../src/remote-identity.js";

const require = createRequire(import.meta.url);
const { version } = require("../package.json") as { version: string };
const ORIGINAL_ENV = { ...process.env };

export {
  existsSync,
  mkdirSync,
  ORIGINAL_ENV,
  os,
  path,
  readFileSync,
  runCli,
  version,
  writeFileSync,
};

export function localRepoId(remotePath: string): string {
  const realPath =
    process.platform === "win32" ? realpathSync.native(remotePath) : realpathSync(remotePath);
  const canonicalPath = realPath.endsWith(".git") ? realPath.slice(0, -4) : realPath;
  return pathToFileURL(canonicalPath).href;
}

export function localManagedRepoPath(tempHome: string, remotePathOrId: string): string {
  const id = remotePathOrId.startsWith("file://") ? remotePathOrId : localRepoId(remotePathOrId);
  const segments = getFileManagedPathSegments(id).map(encodeManagedPathSegment);
  const repoName = segments.pop() as string;

  return path.join(tempHome, "repos", ...segments, `${repoName}.git`);
}

export function localTransportUrl(remotePath: string): string {
  return pathToFileURL(
    process.platform === "win32" ? realpathSync.native(remotePath) : realpathSync(remotePath)
  ).href;
}

export function makeRepoRecord(repo: {
  id: string;
  managedRepoPath: string;
  name?: string;
  remoteName?: string;
  remoteUrl?: string;
  sourceRepoPath?: string;
  importedAt?: string;
  lastFetchedAt?: string;
}) {
  return {
    id: repo.id,
    importedAt: repo.importedAt ?? "2026-01-01T00:00:00.000Z",
    lastFetchedAt: repo.lastFetchedAt ?? "2026-01-01T00:00:00.000Z",
    managedRepoPath: repo.managedRepoPath,
    name: repo.name ?? repo.id,
    remoteName: repo.remoteName ?? "origin",
    remoteUrl: repo.remoteUrl ?? `https://example.com/${repo.id}.git`,
    sourceRepoPath: repo.sourceRepoPath ?? `/tmp/${repo.id}`,
  };
}

export async function initGitRepo(repoPath: string) {
  execFileSync("git", ["init"], { cwd: repoPath });
}

export async function initBareGitRepo(repoPath: string) {
  execFileSync("git", ["init", "--bare", repoPath]);
}

export async function addGitRemote(repoPath: string, remoteName: string, remotePath: string) {
  execFileSync("git", ["remote", "add", remoteName, remotePath], {
    cwd: repoPath,
  });
}

export async function configureGitIdentity(repoPath: string) {
  execFileSync("git", ["config", "user.name", "Outpost Test"], {
    cwd: repoPath,
  });
  execFileSync("git", ["config", "user.email", "outpost@example.com"], {
    cwd: repoPath,
  });
}

export async function commitFile(
  repoPath: string,
  fileName: string,
  contents: string,
  message: string
) {
  writeFileSync(path.join(repoPath, fileName), contents);
  execFileSync("git", ["add", fileName], { cwd: repoPath });
  execFileSync("git", ["commit", "-m", message], { cwd: repoPath });
}

export async function pushBranch(
  repoPath: string,
  remoteName: string,
  branchName: string,
  extraArgs: ReadonlyArray<string> = []
) {
  execFileSync("git", ["push", ...extraArgs, remoteName, `HEAD:refs/heads/${branchName}`], {
    cwd: repoPath,
  });
}

export async function setBareRepoHead(repoPath: string, branchName: string) {
  execFileSync("git", ["symbolic-ref", "HEAD", `refs/heads/${branchName}`], {
    cwd: repoPath,
  });
}

export async function createManagedRepoFixture(options?: {
  defaultBranch?: string;
  repoName?: string;
}) {
  const tempRepoRoot = createTempDir("outpost-create-repo-");
  const tempRepo = options?.repoName ? path.join(tempRepoRoot, options.repoName) : tempRepoRoot;
  const tempRemoteRoot = createTempDir("outpost-create-remote-");
  const tempRemote = path.join(tempRemoteRoot, `${path.basename(tempRepo)}.git`);
  const defaultBranch = options?.defaultBranch ?? "main";

  mkdirSync(tempRepo, { recursive: true });
  await initBareGitRepo(tempRemote);
  await initGitRepo(tempRepo);
  await configureGitIdentity(tempRepo);
  await addGitRemote(tempRepo, "origin", tempRemote);
  await commitFile(tempRepo, "README.md", `# ${path.basename(tempRepoRoot)}\n`, "initial");

  if (defaultBranch !== "master") {
    execFileSync("git", ["branch", "-M", defaultBranch], { cwd: tempRepo });
  }

  await pushBranch(tempRepo, "origin", defaultBranch, ["-u"]);
  await setBareRepoHead(tempRemote, defaultBranch);

  return {
    defaultBranch,
    tempRemote,
    tempRepo,
  };
}

export async function currentBranch(repoPath: string) {
  return execFileSync("git", ["branch", "--show-current"], {
    cwd: repoPath,
    encoding: "utf8",
  }).trim();
}

export async function currentCommit(repoPath: string) {
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoPath,
    encoding: "utf8",
  }).trim();
}

export function restoreTtyProperty(
  stream: NodeJS.ReadStream | NodeJS.WriteStream,
  descriptor: PropertyDescriptor | undefined
) {
  if (descriptor) {
    Object.defineProperty(stream, "isTTY", descriptor);
    return;
  }

  Reflect.deleteProperty(stream, "isTTY");
}

/** Runs one CLI command with `--json` and parses its single envelope. */
export async function cli(...args: string[]) {
  const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
  out.mockClear();
  err.mockClear();
  const code = await runCli([...args, "--json"]);
  const stdout = out.mock.calls.map((call) => String(call[0])).join("\n");
  const stderr = err.mock.calls.map((call) => String(call[0])).join("\n");
  const diagnostic = JSON.stringify({ args, code, stdout, stderr }, null, 2);
  let envelope: ReturnType<typeof JSON.parse>;
  try {
    // Partial results use stdout even though the command exits nonzero.
    envelope = JSON.parse(stderr || stdout);
  } catch {
    throw new Error(diagnostic);
  }
  return { code, envelope, diagnostic };
}

export async function ok(...args: string[]) {
  const result = await cli(...args);
  expect(result.code, result.diagnostic).toBe(0);
  return result.envelope.data;
}

export async function fail(...args: string[]) {
  const result = await cli(...args);
  expect(result.code, result.diagnostic).toBe(1);
  return result.envelope.error;
}

/** Maps every regular file below `root` to its nanosecond mtime and bytes. */
export function snapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  const visit = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name);
      const stat = lstatSync(file, { bigint: true });
      if (stat.isDirectory()) visit(file);
      else if (stat.isFile())
        result[file] = `${stat.mtimeNs}:${readFileSync(file).toString("base64")}`;
    }
  };
  visit(root);
  return result;
}

/** Asserts every file captured by `snapshot` still has its recorded mtime and bytes. */
export function preserved(before: Record<string, string>) {
  for (const [file, value] of Object.entries(before)) {
    expect(
      `${lstatSync(file, { bigint: true }).mtimeNs}:${readFileSync(file).toString("base64")}`,
      file
    ).toBe(value);
  }
}

export const GIT_STDOUT_SENTINEL = "OUTPOST_GIT_STDOUT_SENTINEL";
export const GIT_STDERR_SENTINEL = "OUTPOST_GIT_STDERR_SENTINEL";
export const noisyGitLine = (sentinel: string, index: number | "%s") =>
  `${sentinel}-${index}-${"x".repeat(64)}`;

/** Puts a POSIX `git` shim on PATH whose `subcommand` floods both streams and exits 23. */
export function installNoisyGitShim(subcommand: string): void {
  const shimRoot = createTempDir("outpost-git-shim-");
  const shimPath = path.join(shimRoot, "git");
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(
    shimPath,
    `#!/bin/sh
if [ "$1" = "${subcommand}" ]; then
  index=0
  while [ "$index" -lt 2048 ]; do
    printf '${noisyGitLine(GIT_STDOUT_SENTINEL, "%s")}\\n' "$index"
    printf '${noisyGitLine(GIT_STDERR_SENTINEL, "%s")}\\n' "$index" >&2
    index=$((index + 1))
  done
  exit 23
fi
exec "$OUTPOST_TEST_REAL_GIT" "$@"
`
  );
  chmodSync(shimPath, 0o755);
  process.env.OUTPOST_TEST_REAL_GIT = realGit;
  process.env.PATH = `${shimRoot}:${process.env.PATH ?? ""}`;
}

export function writeRegistry(tempHome: string, repos: RepoRecord[]): void {
  const registryPath = path.join(tempHome, "repos.json");
  const json = JSON.stringify({ repos }, null, 2);
  writeFileSync(registryPath, `${json}\n`);
}

export function readRegistry(tempHome: string): {
  repos: RepoRecord[];
} {
  const registryPath = path.join(tempHome, "repos.json");
  const raw = JSON.parse(readFileSync(registryPath, "utf8"));
  return raw.version >= 2 ? { ...raw, repos: raw.repositories } : raw;
}

const tempDirsKey = "__outpost_temp_dirs__";

function getTempDirs(): Set<string> {
  if (!(globalThis as Record<string, unknown>)[tempDirsKey]) {
    (globalThis as Record<string, unknown>)[tempDirsKey] = new Set<string>();
  }
  return (globalThis as Record<string, unknown>)[tempDirsKey] as Set<string>;
}

export function trackTempDir(dir: string): string {
  getTempDirs().add(dir);
  return dir;
}

export function createTempDir(prefix = "outpost-test-"): string {
  return trackTempDir(mkdtempSync(path.join(os.tmpdir(), prefix)));
}

export function setupAfterEach(): void {
  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...ORIGINAL_ENV };
    const dirs = getTempDirs();
    for (const dir of dirs) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup failures
      }
    }
    dirs.clear();
  });
}

/** A current-format managed member created from `origin/main` at `baseCommit`. */
export function managedManifestMember(
  home: string,
  repo: { id: string; name: string; managedRepoPath: string },
  baseCommit: string
) {
  return {
    id: repo.id,
    name: repo.name,
    base: "main",
    storage: { kind: "managed" },
    managedPath: path.relative(path.join(home, "repos"), repo.managedRepoPath),
    branchDisposition: "created",
    baseSource: "cached-remote",
    requestedBase: null,
    baseRef: "refs/remotes/origin/main",
    baseCommit,
    worktreePath: repo.name,
  };
}

/**
 * Writes a current-format manifest under the home's default root. Trusting that
 * root needs extended configuration, installed here through `guidance clear`.
 */
export async function writeCurrentManifest(
  home: string,
  ticket: string,
  repositories: ReadonlyArray<ReturnType<typeof managedManifestMember>>
) {
  const config = JSON.parse(readFileSync(path.join(home, "config.json"), "utf8"));
  if (config.version < 2) {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(await runCli(["guidance", "clear"])).toBe(0);
  }
  mkdirSync(path.join(home, "workspaces"), { recursive: true });
  writeFileSync(
    path.join(home, "workspaces", `${ticket}.json`),
    `${JSON.stringify(
      {
        version: 8,
        worktreesRoot: path.join(home, "worktrees"),
        ticket,
        type: "feat",
        branch: `feat/${ticket}`,
        createdAt: new Date(0).toISOString(),
        workspacePath: ticket,
        repositories,
      },
      null,
      2
    )}\n`
  );
}

import { execFileSync, spawn } from "node:child_process";
import {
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
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, expect, vi } from "vitest";

const require = createRequire(import.meta.url);
export const { version } = require("../package.json") as { version: string };
const ORIGINAL_ENV = { ...process.env };

export { existsSync, mkdirSync, os, path, readFileSync, writeFileSync };

export const entry = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const homes = new Set<string>();
const tempDirs = new Set<string>();

export function createTempDir(prefix = "outpost-test-"): string {
  // Windows TEMP may use an 8.3 alias. Match the native paths Git and Outpost record.
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.add(dir);
  return dir;
}

export function setupAfterEach(): void {
  afterEach(() => {
    for (const home of homes) {
      if (existsSync(path.join(home, ".daemon", "daemon.json")))
        execFileSync(process.execPath, [entry, "daemon", "stop"], {
          env: { ...ORIGINAL_ENV, OUTPOST_HOME: home },
          timeout: 35000,
        });
    }
    homes.clear();
    process.env = { ...ORIGINAL_ENV };
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
    tempDirs.clear();
  });
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Outpost Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Outpost Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** Selects a fresh disposable Outpost home for this test. */
export function useHome(): string {
  const home = path.join(createTempDir("outpost-home-"), "home");
  homes.add(home);
  process.env.OUTPOST_HOME = home;
  return home;
}

export type Remote = {
  /** Bare repository acting as the network remote. */
  bare: string;
  /** Working clone used to push new commits to the remote. */
  work: string;
  url: string;
  push: (file: string, content: string, branch?: string) => string;
};

/** A disposable local remote with `main` (and optional extra branches) for real Git flows. */
export function createRemote(
  name: string,
  options: { branches?: string[]; head?: string } = {}
): Remote {
  const root = createTempDir(`outpost-remote-${name}-`);
  const bare = path.join(root, `${name}.git`);
  const work = path.join(root, "work");
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", bare]);
  execFileSync("git", ["init", "--quiet", "--initial-branch=main", work]);
  git(work, "remote", "add", "origin", bare);
  const push = (file: string, content: string, branch = "main") => {
    const current = git(work, "branch", "--show-current");
    if (current !== branch) {
      const exists = git(work, "branch", "--list", branch) !== "";
      git(work, "checkout", "--quiet", ...(exists ? [branch] : ["-b", branch]));
    }
    writeFileSync(path.join(work, file), content);
    git(work, "add", "--", file);
    git(work, "commit", "--quiet", "-m", `${branch}: ${file}`);
    git(work, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
    return git(work, "rev-parse", "HEAD");
  };
  push("README.md", `# ${name}\n`);
  for (const branch of options.branches ?? []) push(`${branch}.txt`, `${branch}\n`, branch);
  git(work, "checkout", "--quiet", "main");
  if (options.head) git(bare, "symbolic-ref", "HEAD", `refs/heads/${options.head}`);
  return { bare, work, url: pathToFileURL(bare).href, push };
}

export function start(args: string[], options: { cwd?: string; binary?: string } = {}) {
  if (!process.env.OUTPOST_HOME) throw new Error("Call useHome() before invoking the CLI.");
  const child = spawn(process.execPath, [options.binary ?? entry, ...args], {
    cwd: options.cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "",
    stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  const result = new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, stdout, stderr }));
    }
  );
  return { child, result };
}

export async function cli(...args: string[]) {
  const { code, stdout, stderr } = await start([...args, "--json"]).result;
  const diagnostic = JSON.stringify({ args, code, stdout, stderr });
  expect([0, 1], diagnostic).toContain(code);
  expect(Boolean(stdout) !== Boolean(stderr), diagnostic).toBe(true);
  const envelope = JSON.parse(stderr || stdout);
  expect(envelope.ok, diagnostic).toBe(code === 0);
  return { code, envelope, diagnostic };
}

export async function ok(...args: string[]) {
  const result = await cli(...args);
  expect(result.code, result.diagnostic).toBe(0);
  return result.envelope.data;
}

/** Expects an error envelope and returns its error. */
export async function fail(...args: string[]) {
  const result = await cli(...args);
  expect(result.code, result.diagnostic).toBe(1);
  expect(result.envelope.error, result.diagnostic).toBeDefined();
  return result.envelope.error;
}

/** Expects data with exit status 1 (blocked, partial or not-ready results). */
export async function partial(...args: string[]) {
  const result = await cli(...args);
  expect(result.code, result.diagnostic).toBe(1);
  expect(result.envelope.data, result.diagnostic).toBeDefined();
  return result.envelope.data;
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
  if (existsSync(root)) visit(root);
  return result;
}

/** Asserts every file captured by `snapshot` still has its recorded mtime and bytes. */
export function preserved(before: Record<string, string>) {
  for (const [file, value] of Object.entries(before))
    expect(
      `${lstatSync(file, { bigint: true }).mtimeNs}:${readFileSync(file).toString("base64")}`,
      file
    ).toBe(value);
}

export function storeOf(home: string, id: string) {
  return path.join(home, "repos", `${id}.git`);
}

export function readJson(file: string) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Pause before Git creates one checkout, while earlier members are on disk. */
export function pauseGit(id: string) {
  const dir = createTempDir();
  const file = path.join(dir, "paused");
  process.env.TEST_STORE = storeOf(process.env.OUTPOST_HOME as string, id);
  process.env.TEST_GATE = file;
  process.env.TEST_PATH = process.env.PATH;
  writeFileSync(
    path.join(dir, "git"),
    `#!/bin/sh
if test "$2" = "$TEST_STORE" && test "$3 $4" = "worktree add"; then
  touch "$TEST_GATE"
  while test -f "$TEST_GATE"; do sleep 0.02; done
fi
PATH="$TEST_PATH" exec git "$@"
`,
    { mode: 0o755 }
  );
  process.env.PATH = `${dir}:${process.env.PATH}`;
  return {
    wait: () =>
      vi.waitFor(() => expect(existsSync(file)).toBe(true), { timeout: 5000, interval: 20 }),
    release: () => rmSync(file, { force: true }),
  };
}

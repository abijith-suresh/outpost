import { execFileSync } from "node:child_process";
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
import { runCli } from "../src/index.ts";

const require = createRequire(import.meta.url);
export const { version } = require("../package.json") as { version: string };
export const ORIGINAL_ENV = { ...process.env };

export { existsSync, mkdirSync, os, path, readFileSync, runCli, writeFileSync };

const tempDirs = new Set<string>();

export function createTempDir(prefix = "outpost-test-"): string {
  // Windows TEMP may use an 8.3 alias. Match the native paths Git and Outpost record.
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.add(dir);
  return dir;
}

export function setupAfterEach(): void {
  afterEach(() => {
    vi.restoreAllMocks();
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

/** A detached manager entry that serves the compiled runtime with a stub page. */
export function writeStubManagerChild(file: string): void {
  const serve = pathToFileURL(
    fileURLToPath(new URL("../dist/manager/serve.js", import.meta.url))
  ).href;
  writeFileSync(
    file,
    `import { childMain } from ${JSON.stringify(serve)};
const page = { bytes: Buffer.from("<!doctype html><title>Outpost</title>"), type: "text/html" };
process.exit(await childMain(async () => new Map([["/", page]])).catch(() => 1));
`
  );
}

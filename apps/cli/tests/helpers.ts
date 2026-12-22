import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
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
import { afterEach, expect, inject, vi } from "vitest";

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
  // Windows can hold a folder for a moment after the last process in it exits.
  for (const dir of tempDirs)
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  tempDirs.clear();
});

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
export function useHome(home = path.join(createTempDir("outpost-home-"), "home")): string {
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

type RemoteShape = { branches?: string[]; head?: string };

const pusher =
  (work: string): Remote["push"] =>
  (file, content, branch = "main") => {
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

function buildRemote(name: string, { branches = [], head }: RemoteShape) {
  const root = mkdtempSync(path.join(inject("templates"), "remote-"));
  const bare = path.join(root, `${name}.git`);
  const work = path.join(root, "work");
  const init = ["init", "--quiet", "--template=", "--initial-branch=main"];
  execFileSync("git", [...init, "--bare", bare]);
  execFileSync("git", [...init, work]);
  // A relative URL keeps the pair connected wherever it is copied.
  git(work, "remote", "add", "origin", `../${name}.git`);
  const push = pusher(work);
  push("README.md", `# ${name}\n`);
  for (const branch of branches) push(`${branch}.txt`, `${branch}\n`, branch);
  git(work, "checkout", "--quiet", "main");
  if (head) git(bare, "symbolic-ref", "HEAD", `refs/heads/${head}`);
  return root;
}

const templates = new Map<string, string>();

/**
 * A disposable local remote with `main` (and optional extra branches) for real Git flows.
 * Starting Git is slow on Windows, so each shape is built once per file and then copied.
 */
export function createRemote(name: string, shape: RemoteShape = {}): Remote {
  const key = JSON.stringify([name, shape]);
  const template = templates.get(key) ?? buildRemote(name, shape);
  templates.set(key, template);
  const root = createTempDir(`outpost-remote-${name}-`);
  cpSync(template, root, { recursive: true, preserveTimestamps: true });
  const bare = path.join(root, `${name}.git`);
  const work = path.join(root, "work");
  return { bare, work, url: pathToFileURL(bare).href, push: pusher(work) };
}

export function start(args: string[], options: { cwd?: string; binary?: string } = {}) {
  const home = process.env.OUTPOST_HOME;
  if (!home || !homes.has(home)) throw new Error("Call useHome() before invoking the CLI.");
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

export function wrapGit(script: string) {
  const dir = createTempDir();
  process.env.TEST_PATH = process.env.PATH;
  writeFileSync(path.join(dir, "git"), `#!/bin/sh\n${script}\nPATH="$TEST_PATH" exec git "$@"\n`, {
    mode: 0o755,
  });
  process.env.PATH = `${dir}:${process.env.PATH}`;
}

/** A Git command that `holdOn` stops until `release`. */
function gate(file: string) {
  return {
    wait: () =>
      vi.waitFor(() => expect(existsSync(file)).toBe(true), { timeout: 15000, interval: 20 }),
    release: () => rmSync(file, { force: true }),
  };
}

const holdOn = (file: string) => `touch "${file}"; while test -f "${file}"; do sleep 0.02; done`;

/** Pauses `git worktree remove` for this repository. The fake git needs a POSIX PATH lookup. */
export function pauseRemoval(id: string) {
  const file = path.join(createTempDir(), "paused");
  const store = storeOf(process.env.OUTPOST_HOME as string, id);
  wrapGit(
    `if test "$2" = "${store}" && test "$4 $5" = "worktree remove"; then ${holdOn(file)}; fi`
  );
  return gate(file);
}

/** Pauses `git worktree add` for this repository, through a hook so it also works on Windows. */
export function pauseCheckout(id: string) {
  const hooks = createTempDir();
  // Git for Windows runs hooks in its own shell, which reads forward slashes.
  const file = path.join(hooks, "paused").replaceAll("\\", "/");
  writeFileSync(
    path.join(hooks, "post-checkout"),
    `#!/bin/sh\ncase "$PWD" in */${id}) ${holdOn(file)} ;; esac\n`,
    { mode: 0o755 }
  );
  process.env.GIT_CONFIG_COUNT = "1";
  process.env.GIT_CONFIG_KEY_0 = "core.hooksPath";
  process.env.GIT_CONFIG_VALUE_0 = hooks;
  return gate(file);
}

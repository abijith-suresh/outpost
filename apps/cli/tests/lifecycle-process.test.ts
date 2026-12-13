import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { chmodSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createRemote,
  createTempDir,
  existsSync,
  git,
  ok,
  path,
  readFileSync,
  readJson,
  setupAfterEach,
  storeOf,
  useHome,
  writeFileSync,
} from "./helpers.ts";

setupAfterEach();
const require = createRequire(import.meta.url);
const cliRoot = fileURLToPath(new URL("..", import.meta.url));
const cli = path.join(cliRoot, "dist", "cli.js");
const children = new Set<ChildProcess>();
const pausedPids = new Set<number>();

// Exercise the real executable and its signal handling, not a mocked workflow.
beforeAll(() => {
  execFileSync(
    process.execPath,
    [
      path.join(path.dirname(require.resolve("typescript/package.json")), "bin", "tsc"),
      "-p",
      path.join(cliRoot, "tsconfig.json"),
    ],
    { cwd: cliRoot, stdio: "pipe" }
  );
}, 60_000);
afterEach(() => {
  for (const child of children) child.kill("SIGKILL");
  children.clear();
  for (const pid of pausedPids)
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* Already reaped. */
    }
  pausedPids.clear();
});

function launch(args: string[], env: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, [cli, ...args, "--json"], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  const done = new Promise<{ code: number | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      children.delete(child);
      resolve({ code });
    });
  });
  return { child, done };
}

/** A `git` shim that pauses one exact invocation before running the real Git. */
function pauseGit(match: string[], ignoreTerm = false) {
  const root = createTempDir("outpost-pause-");
  const ready = path.join(root, "ready");
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(
    path.join(root, "git"),
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
${ignoreTerm ? 'process.on("SIGTERM", () => {});' : ""}
const match = ${JSON.stringify(match)};
if (match.every((part) => args.includes(part)) && args.indexOf(match[0]) + 1 === args.indexOf(match[1])) {
  fs.writeFileSync(${JSON.stringify(ready)}, String(process.pid));
  for (;;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
}
const result = require("node:child_process").spawnSync(${JSON.stringify(realGit)}, args, { stdio: "inherit" });
process.exit(result.status ?? 1);
`
  );
  chmodSync(path.join(root, "git"), 0o755);
  return { ready, env: { PATH: `${root}:${process.env.PATH}` } };
}

async function paused(file: string) {
  await vi.waitFor(() => expect(existsSync(file)).toBe(true), { timeout: 15_000, interval: 20 });
  pausedPids.add(Number(readFileSync(file, "utf8")));
}

async function twoRepos() {
  const home = useHome();
  await ok("repo", "add", createRemote("a").url);
  await ok("repo", "add", createRemote("b").url);
  // Initialize both stores so the pause targets only the second worktree.
  await ok("create", "WARM", "--repo", "a", "--repo", "b");
  await ok("remove", "WARM");
  return { home, storeB: storeOf(home, "b") };
}

const heads = (store: string) => git(store, "for-each-ref", "refs/heads");

describe("cancellation in a real process", () => {
  it.each([false, true])(
    "rolls back the first member on SIGTERM during the second worktree (Git ignores SIGTERM: %s)",
    async (ignoreTerm) => {
      const { home, storeB } = await twoRepos();
      const pause = pauseGit([storeB, "worktree"], ignoreTerm);
      const creating = launch(["create", "TERM", "--repo", "a", "--repo", "b"], pause.env);
      await paused(pause.ready);
      expect(existsSync(path.join(home, "worktrees", "TERM", "a"))).toBe(true);
      const started = Date.now();
      creating.child.kill("SIGTERM");
      expect((await creating.done).code).not.toBe(0);
      expect(Date.now() - started).toBeLessThan(8_000);
      expect(existsSync(path.join(home, "worktrees", "TERM"))).toBe(false);
      expect(existsSync(path.join(home, "workspaces", "TERM.json"))).toBe(false);
      expect(existsSync(path.join(home, ".mutation.lock"))).toBe(false);
      expect(heads(storeOf(home, "a"))).toBe("");
      expect(heads(storeB)).toBe("");
    },
    30_000
  );

  it("keeps work added during a cancelled create recorded instead of discarding it", async () => {
    const { home, storeB } = await twoRepos();
    const pause = pauseGit([storeB, "worktree"]);
    const creating = launch(["create", "EDIT", "--repo", "a", "--repo", "b"], pause.env);
    await paused(pause.ready);
    const worktree = path.join(home, "worktrees", "EDIT", "a");
    writeFileSync(path.join(worktree, "draft.txt"), "user work\n");
    creating.child.kill("SIGTERM");
    await creating.done;
    expect(readFileSync(path.join(worktree, "draft.txt"), "utf8")).toBe("user work\n");
    expect(readJson(path.join(home, "workspaces", "EDIT.json")).members).toEqual([
      expect.objectContaining({ id: "a", state: "active" }),
    ]);
    expect(heads(storeB)).toBe("");
  }, 30_000);

  it("leaves an unconfirmed record after SIGKILL that later runs never adopt", async () => {
    const { home, storeB } = await twoRepos();
    const pause = pauseGit([storeB, "worktree"]);
    const creating = launch(["create", "KILL", "--repo", "a", "--repo", "b"], pause.env);
    await paused(pause.ready);
    creating.child.kill("SIGKILL");
    await creating.done;
    const manifest = readJson(path.join(home, "workspaces", "KILL.json"));
    expect(manifest.members.map((m: { state: string }) => m.state)).toEqual(["active", "pending"]);
    const listed = launch(["status", "KILL"]);
    expect((await listed.done).code).toBe(1);
    // The stale lock from the killed process is reported, never reaped.
    expect(existsSync(path.join(home, ".mutation.lock"))).toBe(true);
  }, 30_000);
});

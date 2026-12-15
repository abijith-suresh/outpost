import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getCliBuildInfo } from "../src/build-info.ts";
import { controlProof, newControlKey, sendControl, verifyControl } from "../src/manager/control.ts";
import { readState, statePath } from "../src/manager/runtime.ts";
import { createManager } from "../src/manager/server.ts";
import { ensureManager, stopManager } from "../src/manager/ui.ts";
import { runWarm } from "../src/warm-client.ts";
import {
  createRemote,
  createTempDir,
  existsSync,
  git,
  mkdirSync,
  os,
  path,
  readFileSync,
  readJson,
  setupAfterEach,
  storeOf,
  writeFileSync,
} from "./helpers.ts";

setupAfterEach();
const require = createRequire(import.meta.url);
const cliRoot = fileURLToPath(new URL("..", import.meta.url));
const cliEntry = path.join(cliRoot, "dist", "cli.js");
const fixtures = mkdtempSync(path.join(os.tmpdir(), "outpost-warm-child-"));
const child = path.join(fixtures, "child.mjs");

const homes = new Set<string>();
const pids = new Set<number>();
const children = new Set<ChildProcess>();
const pausedPids = new Set<number>();
const cleanups: Array<() => Promise<unknown>> = [];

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
  const serve = pathToFileURL(path.join(cliRoot, "dist", "manager", "serve.js")).href;
  writeFileSync(
    child,
    `import { childMain } from ${JSON.stringify(serve)};
const page = { bytes: Buffer.from("<!doctype html><title>Outpost</title>"), type: "text/html" };
process.exit(await childMain(async () => new Map([["/", page]])).catch(() => 1));
`
  );
}, 120_000);

afterAll(() => rmSync(fixtures, { recursive: true, force: true }));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn().catch(() => {});
  for (const proc of children) proc.kill("SIGKILL");
  children.clear();
  for (const pid of pausedPids)
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  pausedPids.clear();
  for (const home of homes) await stopManager(home).catch(() => {});
  for (const pid of pids) {
    for (let i = 0; i < 100 && alive(pid); i++) await delay(50);
    if (alive(pid)) process.kill(pid, "SIGKILL");
  }
  homes.clear();
  pids.clear();
});

function warmHome() {
  const home = path.join(createTempDir("outpost-warm-"), "home");
  homes.add(home);
  return home;
}

function runColdSubprocess(args: string[], env: NodeJS.ProcessEnv, cwd = cliRoot) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const proc = spawn(process.execPath, [cliEntry, ...args], {
      cwd,
      env: { ...process.env, ...env, OUTPOST_NO_DAEMON: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.add(proc);
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString("utf8")));
    proc.stderr.on("data", (d) => (stderr += d.toString("utf8")));
    proc.once("error", reject);
    proc.once("close", (code) => {
      children.delete(proc);
      resolve({ code, stdout, stderr });
    });
  });
}

async function runWarmCaptured(
  argv: string[],
  env: NodeJS.ProcessEnv,
  cwd = cliRoot
): Promise<{ code: number | undefined; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const code = await runWarm(argv, {
    env: { ...process.env, ...env },
    cwd,
    child,
    onStdout: (chunk) => {
      stdout += chunk;
    },
    onStderr: (chunk) => {
      stderr += chunk;
    },
  });
  const state = await readState(path.join(env.OUTPOST_HOME!, ".ui")).catch(() => undefined);
  if (typeof state === "object" && state.pid !== process.pid) pids.add(state.pid);
  return { code, stdout, stderr };
}

function pauseGit(match: string[], ignoreTerm = false) {
  const root = createTempDir("outpost-warm-pause-");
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

async function waitPaused(file: string) {
  await vi.waitFor(() => expect(existsSync(file)).toBe(true), { timeout: 15_000, interval: 20 });
  pausedPids.add(Number(readFileSync(file, "utf8")));
}

describe("warm daemon CLI runtime", () => {
  it("keeps cold commands, missing homes, and OUTPOST_NO_DAEMON=1 off the daemon", async () => {
    const home = warmHome();
    const env = { ...process.env, OUTPOST_HOME: home };

    // Home does not exist yet -> returns undefined (cold) and never creates home.
    expect(await runWarm(["list", "--json"], { env, child })).toBeUndefined();
    expect(await runWarm(["doctor", "--json"], { env, child })).toBeUndefined();
    expect(existsSync(home)).toBe(false);

    // Cold-only commands stay cold even when home exists.
    mkdirSync(home, { recursive: true });
    for (const args of [
      ["--help"],
      ["--version"],
      ["help", "create"],
      ["ui"],
      ["ui", "stop"],
      ["describe", "--json"],
      ["docs", "overview"],
      ["update"],
      ["skill", "path"],
      ["skill", "install"],
      ["wat"],
      ["create", "TCK-1"],
    ]) {
      expect(await runWarm(args, { env, child }), args.join(" ")).toBeUndefined();
    }
    expect(existsSync(path.join(home, ".ui"))).toBe(false);

    // Escape hatch forces cold even when a daemon is running.
    const state = await ensureManager(home, 0, child);
    pids.add(state.pid);
    expect(
      await runWarm(["list", "--json"], { env: { ...env, OUTPOST_NO_DAEMON: "1" }, child })
    ).toBeUndefined();
  });

  it("matches cold output and exit codes byte-for-byte across text, --json, cwd, env, and errors", async () => {
    const home = warmHome();
    mkdirSync(home, { recursive: true });
    const env = { OUTPOST_HOME: home };
    const remoteA = createRemote("alpha", { branches: ["dev"] });
    const callerDir = createTempDir("outpost-warm-cwd-");
    const guidanceFile = path.join(callerDir, "extra.txt");
    writeFileSync(guidanceFile, "Warm guidance Ω\n");

    // 1. Register from a relative clone path (tests caller cwd fidelity)
    const warmAdd = await runWarmCaptured(
      ["repo", "add", path.relative(callerDir, remoteA.work), "--id", "alpha", "--json"],
      env,
      callerDir
    );
    expect(warmAdd.code).toBe(0);
    expect(warmAdd.stderr).toBe("");
    const coldAddDup = await runColdSubprocess(
      ["repo", "add", remoteA.url, "--id", "other", "--json"],
      env,
      callerDir
    );
    const warmAddDup = await runWarmCaptured(
      ["repo", "add", remoteA.url, "--id", "other", "--json"],
      env,
      callerDir
    );
    expect(warmAddDup.code).toBe(coldAddDup.code);
    expect(warmAddDup.stdout).toBe(coldAddDup.stdout);
    expect(warmAddDup.stderr).toBe(coldAddDup.stderr);

    // 2. Guidance set from a relative file path (tests caller cwd fidelity)
    const warmGuide = await runWarmCaptured(
      ["guidance", "set", "extra.txt", "--json"],
      env,
      callerDir
    );
    expect(warmGuide.code).toBe(0);
    expect(JSON.parse(warmGuide.stdout).data.extraInstructions).toBe("Warm guidance Ω\n");

    // 3. Create workspace (including custom env forwarded to child Git)
    const warmCreate = await runWarmCaptured(
      ["create", "TCK-10", "--repo", "alpha", "--json"],
      env,
      callerDir
    );
    expect(warmCreate.code).toBe(0);
    expect(warmCreate.stderr).toBe("");

    // 4. Compare parity for list, repo list, status (text & json), config show, doctor, errors
    for (const args of [
      ["list"],
      ["list", "--json"],
      ["repo", "list"],
      ["repo", "list", "--json"],
      ["status", "TCK-10"],
      ["status", "TCK-10", "--json"],
      ["status", "MISSING"],
      ["status", "MISSING", "--json"],
      ["config", "show"],
      ["config", "show", "--json"],
      ["guidance", "preview", "TCK-11", "--repo", "alpha"],
      ["doctor"],
      ["doctor", "--json"],
    ]) {
      const cold = await runColdSubprocess(args, env, callerDir);
      const warm = await runWarmCaptured(args, env, callerDir);
      expect(warm.code, args.join(" ")).toBe(cold.code);
      expect(warm.stdout, `${args.join(" ")} stdout`).toBe(cold.stdout);
      expect(warm.stderr, `${args.join(" ")} stderr`).toBe(cold.stderr);
    }

    // 5. Env forwarding: OUTPOST_GIT_TIMEOUT_MS=0 triggers exact error from caller env
    const coldBadEnv = await runColdSubprocess(["status", "TCK-10", "--json"], {
      ...env,
      OUTPOST_GIT_TIMEOUT_MS: "0",
    });
    const warmBadEnv = await runWarmCaptured(["status", "TCK-10", "--json"], {
      ...env,
      OUTPOST_GIT_TIMEOUT_MS: "0",
    });
    expect(warmBadEnv.code).toBe(coldBadEnv.code);
    expect(warmBadEnv.stderr).toBe(coldBadEnv.stderr);

    // 6. repo add|set --base runs git ls-remote with caller env/credentials and matches cold output.
    const beta = createRemote("beta", { branches: ["develop"] });
    const coldMissingBase = await runColdSubprocess(
      ["repo", "add", beta.url, "--base", "missing", "--json"],
      env,
      callerDir
    );
    const warmMissingBase = await runWarmCaptured(
      ["repo", "add", beta.url, "--base", "missing", "--json"],
      env,
      callerDir
    );
    expect(warmMissingBase.code).toBe(1);
    expect(warmMissingBase.code).toBe(coldMissingBase.code);
    expect(warmMissingBase.stdout).toBe(coldMissingBase.stdout);
    expect(warmMissingBase.stderr).toBe(coldMissingBase.stderr);

    // Caller GIT_CONFIG_* rewrites a dummy URL to the real remote during git ls-remote.
    const credEnv = {
      ...env,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.${beta.url}.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://example.invalid/team/beta-cred.git",
    };
    const warmSetBaseAdd = await runWarmCaptured(
      ["repo", "add", beta.url, "--base", "develop", "--json"],
      env,
      callerDir
    );
    expect(warmSetBaseAdd.code).toBe(0);
    expect(JSON.parse(warmSetBaseAdd.stdout).data.repository.baseBranch).toBe("develop");

    // Verify caller env forwarding on repo add --base using GIT_CONFIG_* insteadOf
    const warmCredAdd = await runWarmCaptured(
      [
        "repo",
        "add",
        "https://example.invalid/team/beta-cred.git",
        "--id",
        "beta-cred",
        "--base",
        "develop",
        "--json",
      ],
      credEnv,
      callerDir
    );
    expect(warmCredAdd.code).toBe(0);
    expect(JSON.parse(warmCredAdd.stdout).data.repository.baseBranch).toBe("develop");

    // Compare repo set --base parity (valid and missing)
    const coldSetMissing = await runColdSubprocess(
      ["repo", "set", "beta", "--base", "nope", "--json"],
      env,
      callerDir
    );
    const warmSetMissing = await runWarmCaptured(
      ["repo", "set", "beta", "--base", "nope", "--json"],
      env,
      callerDir
    );
    expect(warmSetMissing.code).toBe(1);
    expect(warmSetMissing.code).toBe(coldSetMissing.code);
    expect(warmSetMissing.stderr).toBe(coldSetMissing.stderr);

    const warmSetMain = await runWarmCaptured(
      ["repo", "set", "beta", "--base", "main", "--json"],
      env,
      callerDir
    );
    const coldSetMain = await runColdSubprocess(
      ["repo", "set", "beta", "--base", "main", "--json"],
      env,
      callerDir
    );
    expect(warmSetMain.code).toBe(0);
    expect(warmSetMain.code).toBe(coldSetMain.code);
    expect(warmSetMain.stdout).toBe(coldSetMain.stdout);
  }, 30_000);

  it("refuses and restarts an idle daemon with a mismatched version/build, or falls back to cold when busy", async () => {
    const home = warmHome();
    mkdirSync(home, { recursive: true });
    const env = { ...process.env, OUTPOST_HOME: home };

    // Start daemon with real buildInfo
    const first = await ensureManager(home, 0, child);
    pids.add(first.pid);
    const oldBuild = getCliBuildInfo();

    // Caller with a different version/build stops the idle daemon and spawns its own.
    const mismatchedBuild = { version: "99.0.0-test", buildId: "deadbeef12345678" };
    // Since spawned `child` uses real buildInfo, let's test the other direction:
    // start an old-version daemon directly via createManager, then have runWarm replace it!
    await stopManager(home);
    const oldKey = newControlKey();
    const oldManager = await createManager({ home, cwd: home, environment: env }, new Map(), 0, {
      control: oldKey,
      cliInfo: mismatchedBuild,
    });
    cleanups.push(() => oldManager.stop());
    mkdirSync(path.join(home, ".ui"), { recursive: true });
    writeFileSync(
      statePath(path.join(home, ".ui")),
      JSON.stringify({
        format: 1,
        instance: "11111111-1111-1111-1111-111111111111",
        pid: process.pid,
        port: oldManager.port,
        secret: oldKey.secret,
        startedAt: new Date().toISOString(),
      }),
      { mode: 0o600 }
    );

    // Case A: mismatched daemon is idle -> replaced with real daemon and command succeeds!
    const res = await runWarmCaptured(["list", "--json"], env);
    expect(res.code).toBe(0);
    expect(JSON.parse(res.stdout).data.workspaces).toEqual([]);
    expect(oldManager.server.listening).toBe(false);
    const replaced = await readState(path.join(home, ".ui"));
    expect(typeof replaced).toBe("object");
    if (typeof replaced === "object") {
      expect(replaced.port).not.toBe(oldManager.port);
      pids.add(replaced.pid);
    }

    // Case B: mismatched daemon is busy -> caller falls back to cold without stopping it!
    await stopManager(home);
    const busyKey = newControlKey();
    const busyManager = await createManager({ home, cwd: home, environment: env }, new Map(), 0, {
      control: busyKey,
      cliInfo: { version: "0.0.1-old", buildId: "0000000000000000" },
    });
    cleanups.push(() => busyManager.stop());
    Object.defineProperty(busyManager.operations, "busy", { get: () => true });
    writeFileSync(
      statePath(path.join(home, ".ui")),
      JSON.stringify({
        format: 1,
        instance: "22222222-2222-2222-2222-222222222222",
        pid: process.pid,
        port: busyManager.port,
        secret: busyKey.secret,
        startedAt: new Date().toISOString(),
      }),
      { mode: 0o600 }
    );
    expect(await runWarm(["list", "--json"], { env, child, buildInfo: oldBuild })).toBeUndefined();
    expect(busyManager.server.listening).toBe(true);
  }, 30_000);

  it("handles a daemon killed mid-request without hanging (cold fallback for reads, clean error for mutations)", async () => {
    const home = warmHome();
    mkdirSync(home, { recursive: true });
    const env = { ...process.env, OUTPOST_HOME: home };
    const key = newControlKey();
    const seen = new Set<string>();
    const info = getCliBuildInfo();

    let killAfterStart!: () => void;
    const server = createHttpServer(async (req, res) => {
      if (req.url === "/control/v1/cli" && req.method === "POST") {
        const nonce = verifyControl(req, key, "/control/v1/cli", seen);
        if (!nonce) return res.writeHead(404).end();
        for await (const _ of req) {
        }
        res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
        const mac = controlProof;
        // Send valid signed "start" frame, then destroy socket mid-request.
        const { controlFrameProof } = await import("../src/manager/control.ts");
        res.write(
          `${JSON.stringify({
            seq: 0,
            type: "start",
            mac: controlFrameProof(key, nonce, 0, "start", ""),
          })}\n`
        );
        void mac;
        setTimeout(() => {
          res.socket?.destroy();
          killAfterStart?.();
        }, 20);
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const port = (server.address() as { port: number }).port;
    mkdirSync(path.join(home, ".ui"), { recursive: true });
    writeFileSync(
      statePath(path.join(home, ".ui")),
      JSON.stringify({
        format: 1,
        instance: "33333333-3333-3333-3333-333333333333",
        pid: process.pid,
        port,
        secret: key.secret,
        startedAt: new Date().toISOString(),
      }),
      { mode: 0o600 }
    );

    // Read-only command falls back to cold (returns undefined) cleanly.
    const readOutcome = await runWarm(["list", "--json"], { env, child, buildInfo: info });
    expect(readOutcome).toBeUndefined();

    // Mutating command that already started errors cleanly with valid JSON error envelope.
    let stderr = "";
    const mutOutcome = await runWarm(["create", "TCK-99", "--repo", "svc", "--json"], {
      env,
      child,
      buildInfo: info,
      onStderr: (c) => {
        stderr += c;
      },
    });
    expect(mutOutcome).toBe(1);
    const parsed = JSON.parse(stderr);
    expect(parsed.ok).toBe(false);
    expect(parsed.command).toBe("create");
    expect(parsed.error.reason).toBe("operation-failed");

    // Also test a real detached daemon process killed with SIGKILL mid-request.
    await stopManager(home).catch(() => {});
    rmSync(path.join(home, ".ui"), { recursive: true, force: true });
    const realState = await ensureManager(home, 0, child);
    pids.add(realState.pid);
    const a = createRemote("killmid");
    expect((await runWarmCaptured(["repo", "add", a.url], env)).code).toBe(0);
    const pause = pauseGit([storeOf(home, "killmid"), "worktree"]);
    let mutStderr = "";
    const runningMut = runWarm(["create", "KILLMID", "--repo", "killmid", "--json"], {
      env: { ...env, ...pause.env },
      child,
      onStderr: (c) => {
        mutStderr += c;
      },
    });
    await waitPaused(pause.ready);
    process.kill(realState.pid, "SIGKILL");
    const realMutCode = await runningMut;
    expect(realMutCode).toBe(1);
    expect(JSON.parse(mutStderr).error.reason).toBe("operation-failed");
  }, 30_000);

  it("cancels an in-flight remote action on SIGINT/SIGTERM and releases locks", async () => {
    const home = warmHome();
    mkdirSync(home, { recursive: true });
    const env = { ...process.env, OUTPOST_HOME: home };
    const state = await ensureManager(home, 0, child);
    pids.add(state.pid);

    const a = createRemote("a");
    const b = createRemote("b");
    expect((await runWarmCaptured(["repo", "add", a.url], env)).code).toBe(0);
    expect((await runWarmCaptured(["repo", "add", b.url], env)).code).toBe(0);
    expect(
      (await runWarmCaptured(["create", "WARM", "--repo", "a", "--repo", "b"], env)).code
    ).toBe(0);
    expect((await runWarmCaptured(["remove", "WARM"], env)).code).toBe(0);

    const pause = pauseGit([storeOf(home, "b"), "worktree"], true);
    const proc = spawn(
      process.execPath,
      [cliEntry, "create", "CTRLC", "--repo", "a", "--repo", "b", "--json"],
      {
        env: { ...process.env, ...env, ...pause.env },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    children.add(proc);
    const done = new Promise<number | null>((resolve, reject) => {
      proc.once("error", reject);
      proc.once("close", (code) => {
        children.delete(proc);
        resolve(code);
      });
    });

    await waitPaused(pause.ready);
    expect(existsSync(path.join(home, "worktrees", "CTRLC", "a"))).toBe(true);
    const startedAt = Date.now();
    proc.kill("SIGINT");
    const exitCode = await done;
    expect(exitCode).not.toBe(0);
    expect(Date.now() - startedAt).toBeLessThan(8_000);
    expect(existsSync(path.join(home, "worktrees", "CTRLC"))).toBe(false);
    expect(existsSync(path.join(home, "workspaces", "CTRLC.json"))).toBe(false);
    expect(existsSync(path.join(home, ".mutation.lock"))).toBe(false);
    // Daemon itself stays healthy and serves subsequent commands.
    expect((await runWarmCaptured(["list", "--json"], env)).code).toBe(0);
  }, 30_000);

  it("handles concurrent CLI commands safely and respects home lock semantics", async () => {
    const home = warmHome();
    mkdirSync(home, { recursive: true });
    const env = { ...process.env, OUTPOST_HOME: home };
    const state = await ensureManager(home, 0, child);
    pids.add(state.pid);

    const a = createRemote("a");
    expect((await runWarmCaptured(["repo", "add", a.url], env)).code).toBe(0);

    // Concurrent reads + competing creates on the same home.
    const [r1, r2, c1, c2] = await Promise.all([
      runWarmCaptured(["list", "--json"], env),
      runWarmCaptured(["repo", "list", "--json"], env),
      runWarmCaptured(["create", "PAR-1", "--repo", "a", "--json"], env),
      runWarmCaptured(["create", "PAR-2", "--repo", "a", "--json"], env),
    ]);
    expect(r1.code).toBe(0);
    expect(r2.code).toBe(0);
    // At least one create succeeds; if they overlapped, the second cleanly hits lock-held.
    const codes = [c1.code, c2.code].sort();
    expect([
      [0, 0],
      [0, 1],
    ]).toContainEqual(codes);
    if (c1.code === 1) expect(JSON.parse(c1.stderr).error.reason).toBe("lock-held");
    if (c2.code === 1) expect(JSON.parse(c2.stderr).error.reason).toBe("lock-held");
    expect(existsSync(path.join(home, ".mutation.lock"))).toBe(false);
  }, 30_000);

  it("counts CLI requests toward the idle shutdown timer", async () => {
    const home = warmHome();
    mkdirSync(home, { recursive: true });
    const env = { ...process.env, OUTPOST_HOME: home };
    const key = newControlKey();
    const manager = await createManager({ home, cwd: home, environment: env }, new Map(), 0, {
      control: key,
      idleMs: 250,
    });
    cleanups.push(() => manager.stop());
    const closed = new Promise<void>((resolve) => manager.server.once("close", resolve));
    mkdirSync(path.join(home, ".ui"), { recursive: true });
    writeFileSync(
      statePath(path.join(home, ".ui")),
      JSON.stringify({
        format: 1,
        instance: "44444444-4444-4444-4444-444444444444",
        pid: process.pid,
        port: manager.port,
        secret: key.secret,
        startedAt: new Date().toISOString(),
      }),
      { mode: 0o600 }
    );

    // Keep sending CLI commands every 100ms for 400ms (> 250ms idleMs) -> stays alive.
    for (let i = 0; i < 4; i++) {
      const res = await runWarmCaptured(["list", "--json"], env);
      expect(res.code).toBe(0);
      await delay(100);
    }
    expect(manager.server.listening).toBe(true);
    // Once idle, it shuts down.
    await closed;
    expect(manager.server.listening).toBe(false);
  });
});

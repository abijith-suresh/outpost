import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getCliBuildInfo } from "../src/build-info.ts";
import { ALL_COMMANDS, type CommandSpec } from "../src/command-spec.ts";
import { PACKAGE_NAME, runUpdate } from "../src/commands/update.ts";
import { selectedHome } from "../src/home.ts";
import {
  controlProof,
  newControlKey,
  sendCliControl,
  sendControl,
  verifyControl,
} from "../src/manager/control.ts";
import { readState, statePath, WARM_RUNTIME_ENV } from "../src/manager/runtime.ts";
import { createManager } from "../src/manager/server.ts";
import { ensureManager, stopManager } from "../src/manager/ui.ts";
import { SKILL_PROMPT } from "../src/skill-prompt.ts";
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
  version,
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

function argsForColdSpec(spec: CommandSpec): string[] {
  const name = spec.path.join(" ");
  if (name === "skill export") return ["skill", "export", path.join(createTempDir(), "exported")];
  if (name === "docs") return ["docs", "overview"];
  if (name === "describe") return ["describe", "--json"];
  if (name === "help") return ["help", "create"];
  return [...spec.path];
}

describe("warm daemon CLI runtime", () => {
  it("never routes any execution:cold command (or --help/--version) warm and refuses them on /control/v1/cli", async () => {
    const home = warmHome();
    const env = { ...process.env, OUTPOST_HOME: home };
    const coldSpecs = ALL_COMMANDS.filter((spec) => spec.execution === "cold");
    expect(coldSpecs.map((spec) => spec.path.join(" "))).toEqual(
      expect.arrayContaining([
        "docs",
        "skill show",
        "skill path",
        "skill export",
        "skill install",
        "skill remove",
        "skill status",
        "update",
        "describe",
        "help",
        "ui",
        "ui stop",
      ])
    );

    // Home missing -> cold commands stay cold without creating home.
    for (const spec of coldSpecs) {
      expect(
        await runWarm(argsForColdSpec(spec), { env, child }),
        spec.path.join(" ")
      ).toBeUndefined();
    }
    expect(existsSync(home)).toBe(false);

    // Home exists and daemon is running -> still never routed warm.
    mkdirSync(home, { recursive: true });
    const state = await ensureManager(home, 0, child);
    pids.add(state.pid);
    for (const args of [["--help"], ["--version"], ...coldSpecs.map(argsForColdSpec)]) {
      expect(await runWarm(args, { env, child }), args.join(" ")).toBeUndefined();
    }

    // Even a direct /control/v1/cli request for a cold-only command is refused by the daemon.
    const buildInfo = getCliBuildInfo();
    for (const args of [
      ["update", "--check"],
      ["skill", "status"],
      ["docs", "overview"],
      ["--version"],
    ]) {
      const outcome = await sendCliControl(
        state.port,
        { secret: state.secret },
        {
          version: buildInfo.version,
          buildId: buildInfo.buildId,
          requestId: "55555555-5555-5555-5555-555555555555",
          argv: args,
          cwd: home,
          env: { OUTPOST_HOME: home },
          tty: { stdoutIsTTY: false, stderrIsTTY: false, stdinIsTTY: false },
        },
        { onStdout: () => {}, onStderr: () => {} }
      );
      expect(outcome.kind, args.join(" ")).toBe("busy");
    }
  });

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
    const seen = new Map<string, number>();
    const info = getCliBuildInfo();

    let killAfterStart!: () => void;
    const server = createHttpServer(async (req, res) => {
      if (req.url === "/control/v1/cli" && req.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
        const nonce = verifyControl(req, key, "/control/v1/cli", seen, Buffer.concat(chunks));
        if (!nonce) return res.writeHead(404).end();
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

  it("strips OUTPOST_WARM_RUNTIME from forwarded caller env, warm child processes, and fresh cold CLIs", async () => {
    const home = warmHome();
    mkdirSync(home, { recursive: true });
    const env = { ...process.env, OUTPOST_HOME: home };

    // Build a child script identical to child.ts (setting OUTPOST_WARM_RUNTIME=1).
    const warmChild = path.join(fixtures, "warm-child.mjs");
    const serveUrl = pathToFileURL(path.join(cliRoot, "dist", "manager", "serve.js")).href;
    writeFileSync(
      warmChild,
      `import { childMain } from ${JSON.stringify(serveUrl)};
process.env.${WARM_RUNTIME_ENV} = "1";
const page = { bytes: Buffer.from("<!doctype html><title>Outpost</title>"), type: "text/html" };
process.exit(await childMain(async () => new Map([["/", page]])).catch(() => 1));
`
    );

    const state = await ensureManager(home, 0, warmChild);
    pids.add(state.pid);

    // Install a git shim that records OUTPOST_WARM_RUNTIME seen by spawned git processes.
    const shimDir = createTempDir("outpost-warm-env-shim-");
    const seenLog = path.join(shimDir, "seen.ndjson");
    const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    writeFileSync(
      path.join(shimDir, "git"),
      `#!${process.execPath}
const fs = require("node:fs");
const val = process.env.${WARM_RUNTIME_ENV};
fs.appendFileSync(${JSON.stringify(seenLog)}, JSON.stringify(val === undefined ? null : val) + "\\n");
const result = require("node:child_process").spawnSync(${JSON.stringify(realGit)}, process.argv.slice(2), { stdio: "inherit" });
process.exit(result.status ?? 1);
`
    );
    chmodSync(path.join(shimDir, "git"), 0o755);

    const remote = createRemote("envstrip");
    // Forwarded caller env contains OUTPOST_WARM_RUNTIME=1, and daemon process itself has OUTPOST_WARM_RUNTIME=1.
    let stdout = "";
    const warmAdd = await runWarm(["repo", "add", remote.url, "--base", "main", "--json"], {
      env: {
        ...env,
        PATH: `${shimDir}:${process.env.PATH ?? ""}`,
        [WARM_RUNTIME_ENV]: "1",
      },
      cwd: cliRoot,
      child: warmChild,
      onStdout: (c) => {
        stdout += c;
      },
    });
    expect(warmAdd).toBe(0);
    expect(JSON.parse(stdout).ok).toBe(true);
    const seenValues = readFileSync(seenLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(seenValues.length).toBeGreaterThan(0);
    expect(seenValues.every((v) => v === null)).toBe(true);

    // Fresh cold CLI process clears inherited OUTPOST_WARM_RUNTIME=1 so cold commands and their children run cleanly.
    const freshCold = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const proc = spawn(process.execPath, [cliEntry, "skill", "path", "--json"], {
          cwd: cliRoot,
          env: { ...env, [WARM_RUNTIME_ENV]: "1" },
          stdio: ["ignore", "pipe", "pipe"],
        });
        children.add(proc);
        let out = "";
        let err = "";
        proc.stdout.on("data", (d) => (out += d.toString("utf8")));
        proc.stderr.on("data", (d) => (err += d.toString("utf8")));
        proc.once("error", reject);
        proc.once("close", (code) => {
          children.delete(proc);
          resolve({ code, stdout: out, stderr: err });
        });
      }
    );
    expect(freshCold.code, freshCold.stderr).toBe(0);
    expect(JSON.parse(freshCold.stdout).ok).toBe(true);

    const coldGit = await new Promise<{ code: number | null; stderr: string }>(
      (resolve, reject) => {
        const proc = spawn(
          process.execPath,
          [cliEntry, "create", "ENV-1", "--repo", "envstrip", "--json"],
          {
            cwd: cliRoot,
            env: {
              ...env,
              PATH: `${shimDir}:${process.env.PATH ?? ""}`,
              OUTPOST_NO_DAEMON: "1",
              [WARM_RUNTIME_ENV]: "1",
            },
            stdio: ["ignore", "pipe", "pipe"],
          }
        );
        children.add(proc);
        let err = "";
        proc.stderr.on("data", (d) => (err += d.toString("utf8")));
        proc.once("error", reject);
        proc.once("close", (code) => {
          children.delete(proc);
          resolve({ code, stderr: err });
        });
      }
    );
    expect(coldGit.code, coldGit.stderr).toBe(0);
    const allSeen = readFileSync(seenLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(allSeen.every((v) => v === null)).toBe(true);
  }, 30_000);

  it("stops the running warm daemon during outpost update before installing", async () => {
    const home = warmHome();
    mkdirSync(home, { recursive: true });
    const env = { ...process.env, OUTPOST_HOME: home };

    // Start a warm daemon on this home via a normal warm command.
    const warmList = await runWarmCaptured(["list", "--json"], env);
    expect(warmList.code).toBe(0);
    const stateBefore = await readState(path.join(home, ".ui"));
    expect(typeof stateBefore).toBe("object");
    if (typeof stateBefore !== "object") return;
    expect(alive(stateBefore.pid)).toBe(true);

    // Fake global npm prefix + fake npm shim that checks the daemon is already stopped at install time.
    const root = createTempDir("outpost-update-warm-");
    const prefix = path.join(root, "prefix");
    const globalRoot = path.join(prefix, "lib", "node_modules");
    const packageRoot = path.join(globalRoot, "@abijith-suresh", "outpost");
    mkdirSync(packageRoot, { recursive: true });
    const binDir = path.join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    const installedEntry = path.join(packageRoot, "dist", "cli.js");
    const installedBin = path.join(prefix, "bin", "outpost");
    const installSawState = path.join(root, "saw-state.txt");

    const fakeScript = path.join(binDir, "fake-npm.mjs");
    writeFileSync(
      fakeScript,
      `import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
if (args[0] === "view") { console.log("9.9.9"); process.exit(0); }
if (args[0] === "root") { console.log(${JSON.stringify(globalRoot)}); process.exit(0); }
if (args[0] === "install") {
  writeFileSync(${JSON.stringify(installSawState)}, String(existsSync(${JSON.stringify(statePath(path.join(home, ".ui")))})));
  mkdirSync(path.dirname(${JSON.stringify(installedEntry)}), { recursive: true });
  writeFileSync(${JSON.stringify(installedEntry)}, 'if (process.argv.includes("--version")) console.log("9.9.9");');
  mkdirSync(path.dirname(${JSON.stringify(installedBin)}), { recursive: true });
  writeFileSync(${JSON.stringify(installedBin)}, '#!/bin/sh\\necho "9.9.9"\\n', { mode: 0o755 });
  process.exit(0);
}
process.exit(1);
`
    );
    const npmShim = path.join(binDir, "npm");
    writeFileSync(
      npmShim,
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeScript)} "$@"\n`
    );
    chmodSync(npmShim, 0o755);

    process.env.PATH = `${binDir}:${process.env.PATH ?? ""}`;
    process.env.OUTPOST_HOME = home;
    const data = await Effect.runPromise(
      runUpdate({ version, asJson: true, packageRoot, home }).pipe(
        Effect.provide(NodeServices.layer)
      )
    );
    expect(data).toMatchObject({
      to: "9.9.9",
      updated: true,
      managerStopped: true,
    });
    expect(readFileSync(installSawState, "utf8")).toBe("false");
    expect(existsSync(statePath(path.join(home, ".ui")))).toBe(false);
    expect(await sendControl(stateBefore.port, { secret: stateBefore.secret }, "ping")).toEqual({
      kind: "gone",
    });
  }, 30_000);

  it("engages warm with a relative OUTPOST_HOME resolved against the caller cwd", async () => {
    const callerDir = createTempDir("outpost-warm-relative-");
    const home = path.join(callerDir, "rel-home");
    mkdirSync(home, { recursive: true });
    homes.add(home);
    let stdout = "";
    let stderr = "";
    const code = await runWarm(["list", "--json"], {
      env: { ...process.env, OUTPOST_HOME: "rel-home" },
      cwd: callerDir,
      child,
      onStdout: (chunk) => {
        stdout += chunk;
      },
      onStderr: (chunk) => {
        stderr += chunk;
      },
    });
    expect(code, stderr).toBe(0);
    expect(JSON.parse(stdout).data.workspaces).toEqual([]);
    const state = await readState(path.join(home, ".ui"));
    expect(typeof state).toBe("object");
    if (typeof state === "object") pids.add(state.pid);
  }, 30_000);

  it("treats an empty OUTPOST_HOME as unset on every path", () => {
    const user = path.join(os.tmpdir(), "user");
    expect(selectedHome({ OUTPOST_HOME: "", HOME: user }, "/caller")).toBe(
      path.join(user, ".outpost")
    );
  });

  it("gives identical first-run skill prompt behaviour on warm and cold runs", async () => {
    // Spawn the real binary entry point behind a faked TTY (stdin/stdout are
    // pipes, so patch isTTY and scrub agent/CI env before importing cli.js).
    const wrapper = path.join(fixtures, "tty-wrapper.mjs");
    writeFileSync(
      wrapper,
      [
        'Object.defineProperty(process.stdin, "isTTY", { value: true });',
        'Object.defineProperty(process.stdout, "isTTY", { value: true });',
        "for (const key of Object.keys(process.env)) {",
        '  if (key === "CI" || key === "AI_AGENT" || key === "CLAUDECODE" || key.startsWith("CLAUDE_CODE") || key === "CODEX" || key.startsWith("CODEX_") || key.startsWith("OPENCODE") || key === "GEMINI_CLI" || key.startsWith("GEMINI_CLI_") || key.startsWith("CURSOR_") || key.startsWith("COPILOT_") || key.startsWith("AIDER_") || key === "AIDER" || key === "ANTIGRAVITY_AGENT" || key === "AUGMENT_AGENT" || key === "REPL_ID" || key === "OUTPOST_NO_SKILL_PROMPT") delete process.env[key];',
        "}",
        `await import(${JSON.stringify(pathToFileURL(cliEntry).href)});`,
        "",
      ].join("\n")
    );

    const runTty = (
      args: string[],
      env: NodeJS.ProcessEnv
    ): Promise<{ code: number | null; stdout: string; stderr: string }> =>
      new Promise((resolve, reject) => {
        const cleanEnv: NodeJS.ProcessEnv = { ...process.env, ...env };
        delete cleanEnv.OUTPOST_NO_SKILL_PROMPT;
        const proc = spawn(process.execPath, [wrapper, ...args], {
          cwd: cliRoot,
          env: cleanEnv,
          stdio: ["pipe", "pipe", "pipe"],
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
        proc.stdin.end("n\n");
      });

    const noteDaemonPid = async (home: string) => {
      const state = await readState(path.join(home, ".ui")).catch(() => undefined);
      if (typeof state === "object") pids.add(state.pid);
    };

    // Successful eligible command: both paths prompt once and store the decline.
    for (const mode of ["cold", "warm"] as const) {
      const home = warmHome();
      mkdirSync(home, { recursive: true });
      const result = await runTty(["list"], {
        OUTPOST_HOME: home,
        ...(mode === "cold" ? { OUTPOST_NO_DAEMON: "1" } : {}),
      });
      await noteDaemonPid(home);
      expect(result.code, `${mode}: ${result.stderr}`).toBe(0);
      expect(result.stdout, mode).toContain("No workspaces.");
      expect(result.stdout, mode).toContain(SKILL_PROMPT);
      expect(readJson(path.join(home, "preferences.json")).skill.choice, mode).toBe("declined");
    }

    // Failed command: neither path prompts or stores a preference.
    for (const mode of ["cold", "warm"] as const) {
      const home = warmHome();
      mkdirSync(home, { recursive: true });
      const result = await runTty(["status", "MISSING"], {
        OUTPOST_HOME: home,
        ...(mode === "cold" ? { OUTPOST_NO_DAEMON: "1" } : {}),
      });
      await noteDaemonPid(home);
      expect(result.code, `${mode}: ${result.stdout} ${result.stderr}`).toBe(1);
      expect(result.stdout + result.stderr, mode).not.toContain(SKILL_PROMPT);
      expect(existsSync(path.join(home, "preferences.json")), mode).toBe(false);
    }
  }, 60_000);
});

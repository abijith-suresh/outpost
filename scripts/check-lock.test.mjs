import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  acquireLock,
  defaultLockDir,
  LOCAL_CONCURRENCY,
  localCheckEnv,
  runWithLock,
} from "./check-lock.mjs";
import { buildTscArgs } from "./tsc.mjs";

const lockScript = fileURLToPath(new URL("./check-lock.mjs", import.meta.url));

function cleanLockEnv(lockDir, extra = {}) {
  const env = { ...process.env, OUTPOST_CHECK_LOCK_DIR: lockDir, ...extra };
  for (const key of ["CI", "OUTPOST_NO_TEST_LOCK", "OUTPOST_CHECK_LOCK_HELD"]) {
    if (!(key in extra)) delete env[key];
  }
  return env;
}

function spawnLocked(args, env) {
  const child = spawn(process.execPath, [lockScript, ...args], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  return { child, exited, getStderr: () => stderr, getStdout: () => stdout };
}

async function waitUntil(predicate, message, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(message);
}

test("acquire and release create the lock directory with pid and clean up on success and failure", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "outpost-lock-test-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const lockDir = join(temp, "lock");

  const okCode = await runWithLock(
    process.execPath,
    [
      "-e",
      `const fs = require("node:fs");
       const pid = fs.readFileSync(process.env.LOCK_PID, "utf8").trim();
       if (pid !== process.env.EXPECTED_PID) process.exit(2);
       if (process.env.OUTPOST_CHECK_LOCK_HELD !== "1") process.exit(3);`,
    ],
    {
      env: cleanLockEnv(lockDir, {
        LOCK_PID: join(lockDir, "pid"),
        EXPECTED_PID: String(process.pid),
      }),
      lockDir,
    }
  );
  assert.equal(okCode, 0);
  assert.equal(existsSync(lockDir), false);

  const failCode = await runWithLock(process.execPath, ["-e", "process.exit(7);"], {
    env: cleanLockEnv(lockDir),
    lockDir,
  });
  assert.equal(failCode, 7);
  assert.equal(existsSync(lockDir), false);

  const missing = await spawnLocked([join(temp, "missing-command")], cleanLockEnv(lockDir)).exited;
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /ENOENT/);
  assert.equal(existsSync(lockDir), false);

  assert(defaultLockDir({ OUTPOST_CHECK_LOCK_DIR: lockDir }).endsWith("lock"));
  assert(defaultLockDir({}).startsWith(tmpdir()));
});

test("a second runner prints one waiting line, waits, and nested invocations pass through", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "outpost-lock-wait-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const lockDir = join(temp, "lock");
  const marker = join(temp, "started");

  const first = spawnLocked(
    [
      process.execPath,
      "-e",
      `const fs = require("node:fs");
       fs.writeFileSync(${JSON.stringify(marker)}, "first");
       setTimeout(() => {}, 1500);`,
    ],
    cleanLockEnv(lockDir)
  );
  await waitUntil(() => existsSync(marker), "First locked command did not start");

  const messages = [];
  const second = runWithLock(
    process.execPath,
    [
      "-e",
      `const fs = require("node:fs");
       fs.appendFileSync(${JSON.stringify(marker)}, ",second");`,
    ],
    {
      env: cleanLockEnv(lockDir),
      lockDir,
      pollIntervalMs: 100,
      stderr: {
        write(line) {
          messages.push(line);
        },
      },
    }
  );

  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(readFileSync(marker, "utf8"), "first");
  assert.equal(messages.length, 1);
  assert.match(messages[0], /Waiting for local check lock held by pid \d+/);

  const firstResult = await first.exited;
  assert.equal(firstResult.code, 0);
  const secondCode = await second;
  assert.equal(secondCode, 0);
  assert.equal(readFileSync(marker, "utf8"), "first,second");
  assert.equal(existsSync(lockDir), false);

  // Nested invocation inside a locked parent passes straight through without deadlocking.
  const nestedCode = await runWithLock(
    process.execPath,
    [
      lockScript,
      process.execPath,
      "-e",
      `if (process.env.OUTPOST_CHECK_LOCK_HELD !== "1") process.exit(4);`,
    ],
    {
      env: cleanLockEnv(lockDir),
      lockDir,
    }
  );
  assert.equal(nestedCode, 0);
  assert.equal(existsSync(lockDir), false);
});

test("stale lock from a dead process is taken over automatically", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "outpost-lock-stale-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const lockDir = join(temp, "lock");

  // Spawn a child that exits immediately after creating a stale lock directory or simulate a killed holder.
  const doomed = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000);"], {
    stdio: "ignore",
  });
  const deadPid = doomed.pid;
  assert(deadPid);
  doomed.kill("SIGKILL");
  await new Promise((resolve) => doomed.once("exit", resolve));

  mkdirSync(lockDir);
  writeFileSync(join(lockDir, "pid"), `${deadPid}\n`, "utf8");

  const code = await runWithLock(
    process.execPath,
    [
      "-e",
      `const fs = require("node:fs");
       const recorded = fs.readFileSync(process.env.LOCK_PID, "utf8").trim();
       if (recorded !== process.env.EXPECTED_PID) process.exit(2);`,
    ],
    {
      env: cleanLockEnv(lockDir, {
        LOCK_PID: join(lockDir, "pid"),
        EXPECTED_PID: String(process.pid),
      }),
      lockDir,
      pollIntervalMs: 50,
    }
  );
  assert.equal(code, 0);
  assert.equal(existsSync(lockDir), false);
});

test("CI and OUTPOST_NO_TEST_LOCK bypass the lock without waiting or touching lock files", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "outpost-lock-bypass-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const lockDir = join(temp, "lock");
  const release = await acquireLock({ lockDir });
  t.after(() => release());

  for (const extra of [{ CI: "true" }, { OUTPOST_NO_TEST_LOCK: "1" }]) {
    const started = Date.now();
    const result = await spawnLocked(
      [process.execPath, "-e", `if (process.env.OUTPOST_CHECK_LOCK_HELD) process.exit(2);`],
      cleanLockEnv(lockDir, extra)
    ).exited;
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert(Date.now() - started < 1000);
    assert.equal(existsSync(lockDir), true);
  }
  release();
  assert.equal(existsSync(lockDir), false);
});

test("SIGINT and SIGTERM reach the child and its descendants before releasing the lock", {
  skip: process.platform === "win32",
}, async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "outpost-lock-signal-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));

  for (const signal of ["SIGINT", "SIGTERM"]) {
    const lockDir = join(temp, `lock-${signal}`);
    const marker = join(temp, `ready-${signal}`);
    const childMarker = join(temp, `child-${signal}`);
    const descendants = [false, true].map((detached) => ({
      detached,
      ready: join(temp, `ready-${signal}-${detached}`),
      caught: join(temp, `caught-${signal}-${detached}`),
    }));
    const descendantCode = ({ ready, caught }) => `
      const fs = require("node:fs");
      process.on(${JSON.stringify(signal)}, () => {
        fs.writeFileSync(${JSON.stringify(caught)}, "caught");
        process.exit(0);
      });
      fs.writeFileSync(${JSON.stringify(ready)}, "ready");
      setInterval(() => {}, 1000);`;
    const proc = spawnLocked(
      [
        process.execPath,
        "-e",
        `const fs = require("node:fs");
         const { spawn } = require("node:child_process");
         const descendants = ${JSON.stringify(descendants.map((config) => [config.detached, descendantCode(config)]))};
         for (const [detached, code] of descendants) {
           spawn(process.execPath, ["-e", code], { detached, stdio: "ignore" });
         }
         process.on(${JSON.stringify(signal)}, () => {
           fs.writeFileSync(${JSON.stringify(childMarker)}, "caught");
         });
         fs.writeFileSync(${JSON.stringify(marker)}, "ready");`,
      ],
      cleanLockEnv(lockDir)
    );
    await waitUntil(
      () => existsSync(marker) && descendants.every(({ ready }) => existsSync(ready)),
      "Locked process tree did not start"
    );
    proc.child.kill(signal);
    const result = await proc.exited;
    assert.equal(result.code, signal === "SIGINT" ? 130 : 143);
    assert.equal(readFileSync(childMarker, "utf8"), "caught");
    for (const { caught } of descendants) assert.equal(readFileSync(caught, "utf8"), "caught");
    assert.equal(existsSync(lockDir), false);
  }

  // Interrupting a runner while waiting must leave the active holder's lock intact.
  const holdDir = join(temp, "lock-held");
  const release = await acquireLock({ lockDir: holdDir });
  try {
    const waiter = spawnLocked([process.execPath, "-e", "process.exit(0);"], cleanLockEnv(holdDir));
    await waitUntil(
      () => waiter.getStderr().includes("Waiting for local check lock"),
      "Waiter did not print waiting line"
    );
    waiter.child.kill("SIGTERM");
    const waiterResult = await waiter.exited;
    assert.equal(waiterResult.code, 143);
    assert.equal(existsSync(join(holdDir, "pid")), true);
  } finally {
    release();
  }
});

test("SIGTERM escalates when the wrapped process ignores it", {
  skip: process.platform === "win32",
  timeout: 10000,
}, async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "outpost-lock-escalate-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const lockDir = join(temp, "lock");
  const proc = spawnLocked(
    [
      "node",
      "-e",
      'process.on("SIGTERM", () => {}); console.log(process.pid); setInterval(() => {}, 1000);',
    ],
    cleanLockEnv(lockDir)
  );
  await waitUntil(() => /^\d+\n$/.test(proc.getStdout()), "Wrapped process did not start");
  const pid = Number(proc.getStdout());
  t.after(() => {
    if (proc.child.exitCode === null) proc.child.kill("SIGTERM");
  });
  proc.child.kill("SIGTERM");
  assert.equal((await proc.exited).code, 143);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.equal(existsSync(lockDir), false);
});

test("terminating the top-level npm command cleans up its lock and child", {
  skip: process.platform === "win32",
  timeout: 10000,
}, async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "outpost-lock-npm-signal-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const lockDir = join(temp, "lock");
  const ready = join(temp, "ready");
  writeFileSync(
    join(temp, "package.json"),
    JSON.stringify({ scripts: { check: 'node "$LOCK_SCRIPT" node child.cjs' } })
  );
  writeFileSync(
    join(temp, "child.cjs"),
    'require("node:fs").writeFileSync("ready", String(process.pid)); setInterval(() => {}, 1000);'
  );
  const npm = spawn("npm", ["run", "check"], {
    cwd: temp,
    env: cleanLockEnv(lockDir, { LOCK_SCRIPT: lockScript }),
    stdio: "ignore",
  });
  const exited = new Promise((resolve, reject) => {
    npm.once("error", reject);
    npm.once("exit", resolve);
  });
  t.after(() => {
    if (npm.exitCode === null && npm.signalCode === null) npm.kill("SIGTERM");
  });
  await waitUntil(() => existsSync(ready), "npm did not start the wrapped command");
  const pid = Number(readFileSync(ready, "utf8"));
  npm.kill("SIGTERM");
  await exited;
  await waitUntil(() => !existsSync(lockDir), "npm left the lock held after exiting");
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("shell scripts run in order and keep the lock through the last command", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "outpost-lock-shell-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const lockDir = join(temp, "lock");
  const result = await spawnLocked(
    [
      "--shell",
      'node -e "console.log(process.env.OUTPOST_CHECK_LOCK_HELD)" && node -e "process.exit(process.env.OUTPOST_CHECK_LOCK_HELD ? 7 : 3)"',
    ],
    cleanLockEnv(lockDir)
  ).exited;
  assert.equal(result.stdout.trim(), "1");
  assert.equal(result.code, 7);
  assert.equal(existsSync(lockDir), false);
});

test("local compiler and native thread pools are capped, including with the lock disabled", () => {
  assert(LOCAL_CONCURRENCY >= 1 && LOCAL_CONCURRENCY <= 4);
  const cap = String(LOCAL_CONCURRENCY);
  assert.deepEqual(buildTscArgs(["-p", "tsconfig.json"], {}), [
    "-p",
    "tsconfig.json",
    "--checkers",
    cap,
  ]);
  assert.deepEqual(buildTscArgs(["--build"], {}), [
    "--build",
    "--checkers",
    cap,
    "--builders",
    cap,
  ]);
  assert.deepEqual(buildTscArgs(["-p", "tsconfig.json"], { CI: "true" }), ["-p", "tsconfig.json"]);
  const env = { OUTPOST_NO_TEST_LOCK: "1", BIOME_THREADS: "1", RAYON_NUM_THREADS: "100" };
  assert.deepEqual(localCheckEnv(env), { ...env, RAYON_NUM_THREADS: cap });
  assert.deepEqual(localCheckEnv({ ...env, CI: "true" }), { ...env, CI: "true" });
});

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { availableParallelism, constants, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const { env } = process;
const windows = process.platform === "win32";
const enabled = (value) => value && !/^(0|false)$/i.test(value);
const ci = enabled(env.CI);

if (!ci) {
  const limit = Math.min(4, availableParallelism());
  for (const name of ["BIOME_THREADS", "RAYON_NUM_THREADS"]) {
    const requested = Number(env[name]);
    if (!Number.isInteger(requested) || requested < 1 || requested > limit)
      env[name] = String(limit);
  }
}

async function acquire() {
  // SQLite's writer lock is released by the OS even on a crash. No rows are written.
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(
    join(tmpdir(), `outpost-check-${process.getuid?.() ?? "user"}.sqlite`)
  );
  let waiting = false;
  for (;;) {
    try {
      db.exec("BEGIN IMMEDIATE");
      return db;
    } catch (error) {
      if (error.errcode !== 5) throw error; // SQLITE_BUSY
      if (!waiting) process.stderr.write("Waiting for local check lock...\n");
      waiting = true;
      await delay(250);
    }
  }
}

let [command, ...args] = process.argv.slice(2);
if (command === "--shell") {
  command = windows ? env.ComSpec : "/bin/sh";
  args = windows ? ["/d", "/s", "/c", ...args] : ["-c", ...args];
} else if (command === "npm" || command === "node") {
  if (command === "npm") args.unshift(env.npm_execpath);
  command = process.execPath;
}

// Nested npm scripts share the outer runner's lock and process group.
const skip = ci || enabled(env.OUTPOST_NO_TEST_LOCK);
if (skip && !windows) process.execve(command, [command, ...args], env);
// npm may signal just its script shell, leaving us orphaned.
const parent = process.ppid;
if (!windows)
  setInterval(() => {
    if (process.ppid !== parent) process.kill(process.pid, "SIGTERM");
  }, 250).unref();

const lock = skip ? undefined : await acquire();
env.OUTPOST_NO_TEST_LOCK = "1";
const child = spawn(command, args, { stdio: "inherit", detached: !windows });
let interrupted;
function forward(signal) {
  if (interrupted || !child.pid) return;
  interrupted = signal;
  if (windows) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else {
    process.kill(-child.pid, signal);
    setTimeout(() => process.kill(-child.pid, "SIGKILL"), 1000).unref();
  }
}
process.on("SIGINT", forward);
process.on("SIGTERM", forward);

const [code, signal] = await once(child, "exit");
lock?.close();
const cause = interrupted ?? signal;
process.exitCode = cause ? 128 + constants.signals[cause] : code;

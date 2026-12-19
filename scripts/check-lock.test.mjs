import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("serializes checks, releases on a crash and lets nested commands exit", {
  timeout: 8000,
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "outpost-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir };
  delete env.CI;
  delete env.OUTPOST_NO_TEST_LOCK;
  const lock = fileURLToPath(new URL("./check-lock.mjs", import.meta.url));
  const run = (...args) => spawn(process.execPath, [lock, "node", ...args], { env });

  const holder = run("-e", 'process.stdout.write("ready"); process.stdin.resume()');
  t.after(() => holder.kill("SIGKILL"));
  await once(holder.stdout, "data");
  const next = run(lock, "node", "-e", "process.exit(7)");
  t.after(() => next.kill("SIGKILL"));
  const exit = once(next, "exit");
  const [message] = await once(next.stderr, "data");
  assert.match(String(message), /Waiting for local check lock/);
  holder.kill("SIGKILL");
  holder.stdin.end();
  assert.deepEqual(await exit, [7, null]);
});

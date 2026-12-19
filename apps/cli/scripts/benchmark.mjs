import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "outpost-benchmark-"));
const run = (...args) =>
  execFileSync(process.execPath, args, {
    env: { ...process.env, OUTPOST_HOME: home },
    stdio: "pipe",
  });
const cli = (...args) => run("dist/cli.js", ...args);
const list = () => cli("list", "--json");
const stop = () => cli("daemon", "stop");

function measure(name, operation, after) {
  const times = [];
  for (let i = 0; i < 25; i++) {
    const start = performance.now();
    operation();
    times.push(performance.now() - start);
    after?.();
  }
  times.sort((a, b) => a - b);
  process.stdout.write(
    `${name} (25 processes)  median ${times[12].toFixed(1)} ms  p95 ${times[23].toFixed(1)} ms\n`
  );
}

try {
  measure("node -e ''", () => run("-e", ""));
  measure("--version", () => cli("--version"));
  list();
  measure("list --json, daemon running", list);
  stop();
  measure("list --json, including start", list, stop);
} finally {
  stop();
  rmSync(home, { recursive: true, force: true });
}

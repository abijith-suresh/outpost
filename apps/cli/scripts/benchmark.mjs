import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

// Real fresh processes, one real Git worktree per workspace, no remote network.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cli = join(root, "dist", "cli.js");
const scratch = mkdtempSync(join(tmpdir(), "outpost-benchmark-"));
const home = join(scratch, "home");
const samples = 3;
const env = { ...process.env, OUTPOST_HOME: home };
const run = (command, args, cwd = scratch) =>
  execFileSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
    maxBuffer: 4 * 1024 * 1024,
  });
const git = (cwd, ...args) => run("git", args, cwd);
const outpost = (...args) => run(process.execPath, [cli, ...args]);
const measure = (fn) => {
  const durations = [];
  for (let sample = 0; sample < samples; sample++) {
    const start = performance.now();
    fn();
    durations.push(Math.round(performance.now() - start));
  }
  return {
    medianMs: [...durations].sort((a, b) => a - b)[Math.floor(samples / 2)],
    samplesMs: durations,
  };
};
const report = {
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  samples,
  head: git(root, "rev-parse", "HEAD").trim(),
  workingTreeDirty: git(root, "status", "--porcelain").trim().length > 0,
  startup: {},
  list: {},
};
try {
  report.startup.node = measure(() => run(process.execPath, ["-e", ""]));
  for (const [name, args] of [
    ["version", ["--version"]],
    ["help", ["--help"]],
    ["describe", ["describe", "--json"]],
  ]) {
    report.startup[name] = measure(() => outpost(...args));
  }
  const source = join(scratch, "source");
  const remote = join(scratch, "remote.git");
  mkdirSync(source);
  git(source, "init", "--initial-branch=main");
  git(source, "config", "user.name", "Benchmark");
  git(source, "config", "user.email", "benchmark@example.invalid");
  writeFileSync(join(source, "README.md"), "benchmark\n");
  git(source, "add", ".");
  git(source, "commit", "-m", "fixture");
  git(scratch, "clone", "--bare", source, remote);
  git(source, "remote", "add", "origin", remote);
  outpost("repo", "add", source, "--id", "bench", "--json");
  let fetched = 0;
  report.create = measure(() =>
    outpost("create", `FETCH-${++fetched}`, "--repo", "bench", "--json")
  );
  let created = 0;
  for (const count of [1, 10, 50, 100]) {
    while (created < count)
      outpost("create", `BENCH-${++created}`, "--repo", "bench", "--offline", "--json");
    report.list[count] = measure(() => {
      const output = JSON.parse(outpost("list", "--json"));
      assert.equal(output.data.workspaces.length, count + samples);
    });
    process.stderr.write(`Measured ${count} real workspaces\n`);
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

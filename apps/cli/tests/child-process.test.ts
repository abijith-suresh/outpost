import { execFileSync } from "node:child_process";
import { chmodSync } from "node:fs";
import { NodeServices } from "@effect/platform-node";
import { Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";
import { runGit } from "../src/domain/child-process.ts";
import { ApplicationInvocation } from "../src/domain/context.ts";
import { git } from "../src/domain/git.ts";
import {
  createRemote,
  createTempDir,
  fail,
  ok,
  path,
  setupAfterEach,
  useHome,
  writeFileSync,
} from "./helpers.ts";

setupAfterEach();

function alias(script: string) {
  return ["-c", `alias.probe=!node -e '${script}'`, "probe"];
}

function run<A, E>(effect: Effect.Effect<A, E, ApplicationInvocation | NodeServices.NodeServices>) {
  return Effect.runPromise(
    effect.pipe(
      Effect.provideService(ApplicationInvocation, { home: useHome(), environment: process.env }),
      Effect.provide(NodeServices.layer)
    )
  );
}

describe("Git child processes", () => {
  it("drains finite multi-megabyte stderr before waiting for an exit status", async () => {
    const result = await run(
      runGit(alias('process.stderr.write("x".repeat(2 * 1024 * 1024)); process.exitCode = 23'))
    );
    expect(result.exitCode).toBe(23);
  });
  it("checks exit status before accepting stdout", async () => {
    const args = alias(
      'process.stdout.write("plausible result"); process.stderr.write("failure detail"); process.exitCode = 9'
    );
    await expect(run(git(createTempDir(), args))).rejects.toThrow(/exit status 9.*failure detail/);
  });
  it("bounds retained bytes while draining both streams", async () => {
    const args = alias(
      'process.stdout.write("o".repeat(2 * 1024 * 1024)); process.stderr.write("e".repeat(2 * 1024 * 1024))'
    );
    const result = await run(runGit(args, { maxOutputBytes: 1024 }));
    expect(result.stdout).toEqual({ text: "o".repeat(1024), truncated: true });
    expect(result.stderr).toEqual({ text: "e".repeat(1024), truncated: true });
    expect(result.exitCode).toBe(0);
  });
  it("rejects truncated stdout and terminates on timeout", async () => {
    const args = alias('process.stdout.write("x".repeat(8192))');
    await expect(
      run(git(createTempDir(), args, "operation-failed", { maxOutputBytes: 10 }))
    ).rejects.toThrow(/output limit/);
    process.env.OUTPOST_GIT_TIMEOUT_MS = "100";
    await expect(
      run(Effect.uninterruptible(runGit(alias("setInterval(() => {}, 1000)"))))
    ).rejects.toThrow(/timed out after 100ms/);
  });
  it("terminates a real running child on fiber interruption", async () => {
    const start = Date.now();
    await run(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(runGit(alias("setInterval(() => {}, 1000)")));
        yield* Effect.sleep(100);
        yield* Fiber.interrupt(fiber);
      })
    );
    expect(Date.now() - start).toBeLessThan(3000);
  });
});

it("keeps a fetch failure flooding stderr bounded and classified", async () => {
  const root = createTempDir("outpost-noisy-git-");
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(
    path.join(root, "git"),
    `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes("fetch")) {
  process.stderr.write("x\\n".repeat(200000));
  process.exitCode = 23;
} else {
  const result = require("node:child_process").spawnSync(${JSON.stringify(realGit)}, args, { stdio: "inherit" });
  process.exitCode = result.status ?? 1;
}
`
  );
  chmodSync(path.join(root, "git"), 0o755);
  useHome();
  await ok("repo", "add", createRemote("svc").url);
  process.env.PATH = `${root}:${process.env.PATH}`;
  const error = await fail("create", "T-1", "--repo", "svc");
  expect(error.reason).toBe("fetch-failed");
  expect(error.message.length).toBeLessThan(3000);
});

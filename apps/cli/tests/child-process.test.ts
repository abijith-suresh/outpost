import { NodeServices } from "@effect/platform-node";
import { Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";
import { runGit } from "../src/domain/child-process.ts";
import { ApplicationInvocation } from "../src/domain/context.ts";
import { git } from "../src/domain/git.ts";
import { createTempDir, fail, ok, useHome } from "./helpers.ts";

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
  it("checks exit status before accepting stdout", async () => {
    const args = alias(
      'process.stdout.write("plausible result"); process.stderr.write("failure detail"); process.exitCode = 9'
    );
    await expect(run(git(createTempDir(), args))).rejects.toThrow(
      /git probe failed: failure detail/
    );
  });
  it("bounds retained bytes while draining both streams", async () => {
    const args = alias(
      'process.stdout.write("o".repeat(2 * 1024 * 1024)); process.stderr.write("e".repeat(2 * 1024 * 1024)); process.exitCode = 23'
    );
    const result = await run(runGit(args, { maxOutputBytes: 1024 }));
    expect(result.stdout).toEqual({ text: "o".repeat(1024), truncated: true });
    expect(result.stderr).toEqual({ text: "e".repeat(1024), truncated: true });
    expect(result.exitCode).toBe(23);
  });
  it("filters a listing larger than the output limit", async () => {
    const args = alias(
      'process.stdout.write("H file\\0".repeat(300000) + "h kept\\0" + "H file\\0".repeat(300000))'
    );
    const result = await run(runGit(args, { maxOutputBytes: 1024, keep: /^h / }));
    expect(result.stdout).toEqual({ text: "h kept\0", truncated: false });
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
  useHome();
  await ok("repo", "add", "ssh://git@example.invalid/team/svc.git", "--offline");
  // Emit a URL whose credentials cross the capture limit.
  process.env.GIT_SSH_VARIANT = "ssh";
  process.env.GIT_SSH_COMMAND = `node -e 'process.stderr.write("https://user:secret" + "x".repeat(400000) + "@example.invalid"); process.exitCode = 23' --`;
  const error = await fail("create", "T-1", "--repo", "svc", "--base", "main");
  expect(error.reason).toBe("fetch-failed");
  expect(error.message).toContain("stderr exceeded");
  expect(error.message).not.toContain("secret");
  expect(error.message.length).toBeLessThan(3000);
});

import { describe, expect, it, vi } from "vitest";

import {
  cli,
  createManagedRepoFixture,
  createTempDir,
  existsSync,
  localRepoId,
  path,
  runCli,
  setupAfterEach,
} from "./helpers.ts";

setupAfterEach();

describe("run", () => {
  it("fails before creating anything when selected repos would share a worktree path", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;

    await runCli(["init"]);

    const alpha = await createManagedRepoFixture({
      defaultBranch: "main",
      repoName: "shared-repo",
    });
    const beta = await createManagedRepoFixture({
      defaultBranch: "main",
      repoName: "shared-repo",
    });

    await runCli(["repo", "add", alpha.tempRepo]);
    await runCli(["repo", "add", beta.tempRepo]);

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const exitCode = await runCli([
      "create",
      "--ticket",
      "PATH-123",
      "--type",
      "feat",
      "--repo",
      localRepoId(alpha.tempRemote),
      "--repo",
      localRepoId(beta.tempRemote),
    ]);

    expect(exitCode).toBe(1);
    expect(errorSpy).toHaveBeenNthCalledWith(
      1,
      `Selected repos share the same name shared-repo: ${localRepoId(alpha.tempRemote)}, ${localRepoId(beta.tempRemote)}.`
    );
    expect(existsSync(path.join(tempHome, "worktrees", "PATH-123"))).toBe(false);
  });

  it("returns an error for unknown commands", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const exitCode = await runCli(["wat"]);

    expect(exitCode).toBe(1);
    expect(errorSpy).toHaveBeenNthCalledWith(1, "Unknown command: wat");
    expect(errorSpy).toHaveBeenNthCalledWith(2, "Run `outpost --help` to see available commands.");
  });

  it.each([
    [["repo", "show", ""], "REPO_SHOW_FAILED", "Usage: outpost repo show <id> [--json]"],
    [["repo", "remove", ""], "REPO_REMOVE_FAILED", "Usage: outpost repo remove <id> [--json]"],
    [
      ["repo", "restore", "", "--dry-run"],
      "REPO_RESTORE_FAILED",
      "Usage: outpost repo restore <id> [--dry-run] [--json]",
    ],
    [
      ["repo", "register", "", "--name", "app"],
      "REPO_REGISTER_FAILED",
      "A checkout and --name are required.",
    ],
    [
      ["workspace", "show", ""],
      "WORKSPACE_SHOW_FAILED",
      "Usage: outpost workspace show <ticket> [--json]",
    ],
    [
      ["workspace", "remove", ""],
      "WORKSPACE_REMOVE_FAILED",
      "Usage: outpost workspace remove <ticket> [--json]",
    ],
    [
      ["workspace", "resume", ""],
      "WORKSPACE_RESUME_FAILED",
      "Usage: outpost workspace resume <ticket> [--json]",
    ],
  ])("refuses an explicit empty positional in %j before any work", async (args, code, message) => {
    process.env.OUTPOST_HOME = createTempDir("outpost-test-");
    await runCli(["init"]);

    const result = await cli(...args);
    expect(result.code, result.diagnostic).toBe(1);
    expect(result.envelope.error).toMatchObject({ code, message });
  });
});

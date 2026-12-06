import { execFileSync } from "node:child_process";
import { PassThrough } from "node:stream";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it, vi } from "vitest";
import { requireCommand } from "../src/command-spec.ts";
import * as NewSelector from "../src/commands/new-selector.ts";
import { describeCommand } from "../src/machine-contract.ts";
import * as WorkspaceManifest from "../src/workspace-manifest.ts";
import {
  commitFile,
  createManagedRepoFixture,
  createTempDir,
  currentBranch,
  currentCommit,
  existsSync,
  localRepoId,
  path,
  pushBranch,
  readFileSync,
  restoreTtyProperty,
  runCli,
  setupAfterEach,
} from "./helpers.ts";

setupAfterEach();

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out after ${ms}ms waiting for ${label}`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function makeTtyStreams() {
  const input = new PassThrough() as PassThrough & { isTTY?: boolean };
  const output = new PassThrough() as PassThrough & {
    isTTY?: boolean;
    columns?: number;
    rows?: number;
  };
  input.isTTY = true;
  output.isTTY = true;
  output.columns = 80;
  output.rows = 24;
  return { input, output };
}

async function waitForOutput(
  output: PassThrough,
  predicate: (text: string) => boolean,
  timeoutMs = 2000
): Promise<string> {
  let buffer = "";
  return withTimeout(
    new Promise<string>((resolve) => {
      const onData = (chunk: Buffer | string) => {
        buffer += chunk.toString();
        if (predicate(buffer)) {
          output.off("data", onData);
          resolve(buffer);
        }
      };
      output.on("data", onData);
    }),
    timeoutMs,
    "selector output"
  );
}

describe("outpost new", () => {
  it("creates a workspace with default feat/<ticket> branch", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;
    await runCli(["init"]);

    const alpha = await createManagedRepoFixture({ defaultBranch: "main" });
    await runCli(["repo", "add", alpha.tempRepo]);
    const repoId = localRepoId(alpha.tempRemote);

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const exitCode = await runCli(["new", "TICKET-101", "--repo", repoId]);
    const worktreePath = path.join(
      tempHome,
      "worktrees",
      "TICKET-101",
      path.basename(alpha.tempRepo)
    );

    expect(exitCode).toBe(0);
    expect(infoSpy).toHaveBeenNthCalledWith(1, "outpost new");
    expect(infoSpy).toHaveBeenNthCalledWith(2, "ticket: TICKET-101");
    expect(infoSpy).toHaveBeenNthCalledWith(3, "branch: feat/TICKET-101");
    expect(existsSync(worktreePath)).toBe(true);
    expect(await currentBranch(worktreePath)).toBe("feat/TICKET-101");
  });

  it("overrides default feat branch type with --type", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;
    await runCli(["init"]);

    const alpha = await createManagedRepoFixture({ defaultBranch: "main" });
    await runCli(["repo", "add", alpha.tempRepo]);
    const repoId = localRepoId(alpha.tempRemote);

    const exitCode = await runCli(["new", "BUG-42", "--type", "fix", "--repo", repoId]);
    const worktreePath = path.join(tempHome, "worktrees", "BUG-42", path.basename(alpha.tempRepo));

    expect(exitCode).toBe(0);
    expect(await currentBranch(worktreePath)).toBe("fix/BUG-42");
  });

  it("preserves explicit --repo CLI argument order in output, manifest, and AGENTS.md", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;
    await runCli(["init"]);

    const alpha = await createManagedRepoFixture({ defaultBranch: "main", repoName: "alpha" });
    const beta = await createManagedRepoFixture({ defaultBranch: "main", repoName: "beta" });
    await runCli(["repo", "add", alpha.tempRepo]);
    await runCli(["repo", "add", beta.tempRepo]);

    const alphaId = localRepoId(alpha.tempRemote);
    const betaId = localRepoId(beta.tempRemote);

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const exitCode = await runCli([
      "new",
      "ORDER-1",
      "--repo",
      betaId,
      "--repo",
      alphaId,
      "--json",
    ]);

    expect(exitCode).toBe(0);
    const output = JSON.parse(String(infoSpy.mock.calls[0]?.[0]));
    expect(output.ok).toBe(true);
    expect(output.command).toBe("new");
    expect(output.data.worktrees.map((w: { repoId: string }) => w.repoId)).toEqual([
      betaId,
      alphaId,
    ]);

    const validate = new Ajv2020({ strict: true }).compile(
      describeCommand(requireCommand(["new"])).outputSchema as object
    );
    expect(validate(output)).toBe(true);

    const manifest = JSON.parse(
      readFileSync(path.join(tempHome, "workspaces", "ORDER-1.json"), "utf8")
    );
    expect(manifest.repositories.map((r: { id: string }) => r.id)).toEqual([betaId, alphaId]);

    const agents = readFileSync(path.join(tempHome, "worktrees", "ORDER-1", "AGENTS.md"), "utf8");
    expect(agents.indexOf(betaId)).toBeLessThan(agents.indexOf(alphaId));
  });

  it("bypasses interactive prompting when explicit --repo flags are supplied on a TTY", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;
    await runCli(["init"]);

    const alpha = await createManagedRepoFixture({ defaultBranch: "main" });
    await runCli(["repo", "add", alpha.tempRepo]);
    const repoId = localRepoId(alpha.tempRemote);

    const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    const stdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });

    const selectSpy = vi.spyOn(NewSelector, "selectReposForNew");
    try {
      const exitCode = await runCli(["new", "EXPLICIT-1", "--repo", repoId]);
      expect(exitCode).toBe(0);
      expect(selectSpy).not.toHaveBeenCalled();
    } finally {
      restoreTtyProperty(process.stdin, stdinDescriptor);
      restoreTtyProperty(process.stdout, stdoutDescriptor);
    }
  });

  it("prompts interactively with managed repos unchecked, excludes borrowed clones, and returns deterministic registry order", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;
    await runCli(["init"]);

    const alpha = await createManagedRepoFixture({ defaultBranch: "main", repoName: "alpha" });
    const beta = await createManagedRepoFixture({ defaultBranch: "main", repoName: "beta" });
    const gamma = createTempDir("outpost-borrowed-");
    execFileSync("git", ["init"], { cwd: gamma });
    execFileSync("git", ["config", "user.name", "Outpost Test"], { cwd: gamma });
    execFileSync("git", ["config", "user.email", "outpost@example.com"], { cwd: gamma });
    await commitFile(gamma, "README.md", "# gamma\n", "initial");

    await runCli(["repo", "add", alpha.tempRepo]);
    await runCli(["repo", "add", beta.tempRepo]);
    await runCli(["repo", "register", gamma, "--name", "gamma"]);

    const alphaId = localRepoId(alpha.tempRemote);
    const betaId = localRepoId(beta.tempRemote);
    const listSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await runCli(["repo", "list", "--json"]);
    const repoList = JSON.parse(String(listSpy.mock.calls[0]?.[0]));
    const gammaId = repoList.data.repos.find((r: { name: string }) => r.name === "gamma").id;
    listSpy.mockClear();

    const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    const stdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });

    // Selector must only list managed repositories (excluding borrowed clones like gammaId).
    const selectSpy = vi
      .spyOn(NewSelector, "selectReposForNew")
      .mockImplementation(async ({ availableRepos }) => {
        expect(availableRepos.map((r) => r.id)).toEqual([alphaId, betaId]);
        expect(availableRepos.some((r) => r.id === gammaId)).toBe(false);
        const choices = NewSelector.buildRepoSelectionChoices(availableRepos);
        expect(choices.every((c) => c.checked === false)).toBe(true);
        expect(choices[0]?.name).toContain("alpha");
        expect(choices[0]?.name).toContain(alphaId);
        return [alphaId, betaId];
      });

    try {
      const exitCode = await runCli(["new", "INTERACTIVE-1"]);
      expect(exitCode).toBe(0);
      expect(selectSpy).toHaveBeenCalledTimes(1);

      const manifest = JSON.parse(
        readFileSync(path.join(tempHome, "workspaces", "INTERACTIVE-1.json"), "utf8")
      );
      expect(manifest.repositories.map((r: { id: string }) => r.id)).toEqual([alphaId, betaId]);

      const agents = readFileSync(
        path.join(tempHome, "worktrees", "INTERACTIVE-1", "AGENTS.md"),
        "utf8"
      );
      expect(agents.indexOf(alphaId)).toBeLessThan(agents.indexOf(betaId));
    } finally {
      restoreTtyProperty(process.stdin, stdinDescriptor);
      restoreTtyProperty(process.stdout, stdoutDescriptor);
    }
  });

  it("opens checkbox selector with nothing checked, requires >=1 selection, and preserves registry order", async () => {
    const { input, output } = makeTtyStreams();
    const availableRepos = [
      { id: "repo-alpha", name: "alpha" },
      { id: "repo-beta", name: "beta" },
    ];

    const ready = waitForOutput(output, (text) => text.includes("alpha (repo-alpha)"));
    const selectionPromise = withTimeout(
      NewSelector.selectReposForNew({ availableRepos }, { input, output }),
      3000,
      "required checkbox selection"
    );

    const rendered = await ready;
    expect(rendered).toContain("alpha (repo-alpha)");
    expect(rendered).toContain("beta (repo-beta)");

    // Press Enter with nothing selected: required: true must keep prompt open and show error.
    const requiredShown = waitForOutput(output, (text) =>
      text.includes("At least one choice must be selected")
    );
    input.write("\r");
    await requiredShown;

    // Select second repo first, then first repo, then submit. Output must remain registry order.
    input.write("\x1b[B"); // down to beta
    input.write(" "); // check beta
    input.write("\x1b[A"); // up to alpha
    input.write(" "); // check alpha
    input.write("\r");

    const selected = await selectionPromise;
    expect(selected).toEqual(["repo-alpha", "repo-beta"]);
  });

  it("allows deliberate selection of every repository via checkbox shortcut", async () => {
    const { input, output } = makeTtyStreams();
    const availableRepos = [
      { id: "repo-1", name: "one" },
      { id: "repo-2", name: "two" },
      { id: "repo-3", name: "three" },
    ];

    const ready = waitForOutput(output, (text) => text.includes("three (repo-3)"));
    const selectionPromise = withTimeout(
      NewSelector.selectReposForNew({ availableRepos }, { input, output }),
      3000,
      "select all repositories"
    );

    await ready;
    input.write("a"); // toggle all
    input.write("\r");

    expect(await selectionPromise).toEqual(["repo-1", "repo-2", "repo-3"]);
  });

  it("maps out-of-order prompt return values to deterministic registry order", async () => {
    const selected = await NewSelector.selectReposForNew(
      {
        availableRepos: [
          { id: "repo-a", name: "a" },
          { id: "repo-b", name: "b" },
          { id: "repo-c", name: "c" },
        ],
      },
      {
        prompt: vi.fn(async () => ["repo-c", "repo-a"]),
      }
    );
    expect(selected).toEqual(["repo-a", "repo-c"]);
  });

  it("rejects if a selector returns no repositories", async () => {
    await expect(
      NewSelector.selectReposForNew(
        { availableRepos: [{ id: "repo-a", name: "a" }] },
        { prompt: vi.fn(async () => []) }
      )
    ).rejects.toThrow("At least one repository must be selected.");
  });

  it("handles Ctrl+C / SIGINT during selection without hanging or mutating state", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;
    await runCli(["init"]);

    const alpha = await createManagedRepoFixture({ defaultBranch: "main" });
    await runCli(["repo", "add", alpha.tempRepo]);

    const { input, output } = makeTtyStreams();
    const ready = waitForOutput(output, (text) => text.includes(path.basename(alpha.tempRepo)));
    const promise = withTimeout(
      NewSelector.selectReposForNew(
        {
          availableRepos: [
            { id: localRepoId(alpha.tempRemote), name: path.basename(alpha.tempRepo) },
          ],
        },
        { input, output }
      ),
      2000,
      "Ctrl+C cancellation"
    );

    await ready;
    input.write("\x03");
    await expect(promise).rejects.toThrow(
      "Repository selection cancelled; no workspace was created."
    );
  });

  it("handles AbortController cancellation during selection without hanging", async () => {
    const { input, output } = makeTtyStreams();
    const controller = new AbortController();
    const ready = waitForOutput(output, (text) => text.includes("alpha (repo-a)"));
    const promise = withTimeout(
      NewSelector.selectReposForNew(
        { availableRepos: [{ id: "repo-a", name: "alpha" }] },
        { input, output, signal: controller.signal }
      ),
      2000,
      "AbortController cancellation"
    );

    await ready;
    controller.abort();
    await expect(promise).rejects.toThrow(
      "Repository selection cancelled; no workspace was created."
    );
  });

  it("maps prompt cancellation errors to one clear cancellation error", async () => {
    for (const errorName of ["ExitPromptError", "AbortPromptError", "CancelPromptError"]) {
      const error = new Error(`raw ${errorName}`);
      error.name = errorName;
      await expect(
        NewSelector.selectReposForNew(
          { availableRepos: [{ id: "repo-a", name: "alpha" }] },
          { prompt: vi.fn(async () => Promise.reject(error)) }
        )
      ).rejects.toThrow("Repository selection cancelled; no workspace was created.");
    }
  });

  it.each([
    { name: "TTY EOF", tty: true, close: (s: PassThrough) => s.end() },
    { name: "piped EOF", tty: false, close: (s: PassThrough) => s.end() },
    { name: "destroyed stream", tty: true, close: (s: PassThrough) => s.destroy() },
  ])("handles $name without hanging", async ({ name, tty, close }) => {
    const { input, output } = makeTtyStreams();
    input.isTTY = tty;
    const ready = waitForOutput(output, (text) => text.includes("alpha (repo-a)"));
    const promise = withTimeout(
      NewSelector.selectReposForNew(
        { availableRepos: [{ id: "repo-a", name: "alpha" }] },
        { input, output }
      ),
      2000,
      `${name} cancellation`
    );

    await ready;
    close(input);
    await expect(promise).rejects.toThrow(
      "Repository selection cancelled; no workspace was created."
    );
  });

  it("handles already-closed input stream immediately without hanging", async () => {
    const { input, output } = makeTtyStreams();
    input.end();
    const promise = withTimeout(
      NewSelector.selectReposForNew(
        { availableRepos: [{ id: "repo-a", name: "alpha" }] },
        { input, output }
      ),
      1000,
      "already-closed stream"
    );
    await expect(promise).rejects.toThrow(
      "Repository selection cancelled; no workspace was created."
    );
  });

  it("fails cleanly without mutating state when interactive CLI selection is cancelled", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;
    await runCli(["init"]);

    const alpha = await createManagedRepoFixture({ defaultBranch: "main" });
    await runCli(["repo", "add", alpha.tempRepo]);

    const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    const stdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });

    vi.spyOn(NewSelector, "selectReposForNew").mockRejectedValue(
      new NewSelector.RepoSelectionCancelledError()
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const exitCode = await runCli(["new", "CANCELLED-1"]);
      expect(exitCode).toBe(1);
      expect(errorSpy).toHaveBeenCalledWith(
        "Repository selection cancelled; no workspace was created."
      );
      expect(existsSync(path.join(tempHome, "worktrees", "CANCELLED-1"))).toBe(false);
      expect(existsSync(path.join(tempHome, "workspaces", "CANCELLED-1.json"))).toBe(false);
      expect(existsSync(path.join(tempHome, ".mutation.lock"))).toBe(false);
    } finally {
      restoreTtyProperty(process.stdin, stdinDescriptor);
      restoreTtyProperty(process.stdout, stdoutDescriptor);
    }
  });

  it("fails clearly in non-interactive mode without --repo and never prompts", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;
    await runCli(["init"]);

    const selectSpy = vi.spyOn(NewSelector, "selectReposForNew");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const exitCode = await runCli(["new", "NONINT-1"]);
    expect(exitCode).toBe(1);
    expect(selectSpy).not.toHaveBeenCalled();
    expect(errorSpy.mock.calls[0]?.[0]).toContain("At least one --repo is required");
  });

  it("fails clearly with --json without --repo even on a TTY and never prompts", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;
    await runCli(["init"]);

    const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    const stdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });

    const selectSpy = vi.spyOn(NewSelector, "selectReposForNew");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const exitCode = await runCli(["new", "JSON-NOREPO", "--json"]);
      expect(exitCode).toBe(1);
      expect(selectSpy).not.toHaveBeenCalled();
      const parsed = JSON.parse(String(errorSpy.mock.calls[0]?.[0]));
      expect(parsed.ok).toBe(false);
      expect(parsed.command).toBe("new");
      expect(parsed.error.code).toBe("INVALID_ARGUMENT");
      expect(parsed.error.message).toContain("At least one --repo is required");
    } finally {
      restoreTtyProperty(process.stdin, stdinDescriptor);
      restoreTtyProperty(process.stdout, stdoutDescriptor);
    }
  });

  it("fails clearly when interactive new has no managed repos even if borrowed clones are registered", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;
    await runCli(["init"]);

    const gamma = createTempDir("outpost-borrowed-");
    execFileSync("git", ["init"], { cwd: gamma });
    execFileSync("git", ["config", "user.name", "Outpost Test"], { cwd: gamma });
    execFileSync("git", ["config", "user.email", "outpost@example.com"], { cwd: gamma });
    await commitFile(gamma, "README.md", "# gamma\n", "initial");
    await runCli(["repo", "register", gamma, "--name", "gamma"]);

    const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    const stdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });

    const selectSpy = vi.spyOn(NewSelector, "selectReposForNew");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const exitCode = await runCli(["new", "NOMANAGED-1"]);
      expect(exitCode).toBe(1);
      expect(selectSpy).not.toHaveBeenCalled();
      expect(errorSpy.mock.calls[0]?.[0]).toContain("No repos are available.");
      expect(errorSpy.mock.calls[0]?.[0]).toContain("outpost create");
      expect(errorSpy.mock.calls[0]?.[0]).toContain("--base-source");
      expect(existsSync(path.join(tempHome, "worktrees", "NOMANAGED-1"))).toBe(false);
      expect(existsSync(path.join(tempHome, "workspaces", "NOMANAGED-1.json"))).toBe(false);
    } finally {
      restoreTtyProperty(process.stdin, stdinDescriptor);
      restoreTtyProperty(process.stdout, stdoutDescriptor);
    }
  });

  it("refuses explicit --repo local:<id> before mutation and directs to outpost create with --base-source", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;
    await runCli(["init"]);

    const gamma = createTempDir("outpost-borrowed-");
    execFileSync("git", ["init"], { cwd: gamma });
    execFileSync("git", ["config", "user.name", "Outpost Test"], { cwd: gamma });
    execFileSync("git", ["config", "user.email", "outpost@example.com"], { cwd: gamma });
    await commitFile(gamma, "README.md", "# gamma\n", "initial");

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(await runCli(["repo", "register", gamma, "--name", "gamma", "--json"])).toBe(0);
    const localId = JSON.parse(String(infoSpy.mock.calls[0]?.[0])).data.repository.id as string;

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const exitCode = await runCli(["new", "BORROWED-1", "--repo", localId, "--json"]);
    expect(exitCode).toBe(1);
    const parsed = JSON.parse(String(errorSpy.mock.calls[0]?.[0]));
    expect(parsed.ok).toBe(false);
    expect(parsed.command).toBe("new");
    expect(parsed.error.code).toBe("NEW_FAILED");
    expect(parsed.error.reason).toBe("invalid-arguments");
    expect(parsed.error.message).toContain("outpost create");
    expect(parsed.error.message).toContain("--base-source");
    expect(existsSync(path.join(tempHome, "worktrees", "BORROWED-1"))).toBe(false);
    expect(existsSync(path.join(tempHome, "workspaces", "BORROWED-1.json"))).toBe(false);
    expect(existsSync(path.join(tempHome, ".mutation.lock"))).toBe(false);
  });

  it("supports --dry-run without writing directories, branches, or manifests", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;
    await runCli(["init"]);

    const alpha = await createManagedRepoFixture({ defaultBranch: "main" });
    await runCli(["repo", "add", alpha.tempRepo]);
    const repoId = localRepoId(alpha.tempRemote);

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const exitCode = await runCli(["new", "DRY-1", "--repo", repoId, "--dry-run", "--json"]);

    expect(exitCode).toBe(0);
    const output = JSON.parse(String(infoSpy.mock.calls[0]?.[0]));
    expect(output).toMatchObject({
      ok: true,
      command: "new",
      data: {
        ticket: "DRY-1",
        type: "feat",
        branch: "feat/DRY-1",
        dryRun: true,
      },
    });
    expect(existsSync(path.join(tempHome, "worktrees", "DRY-1"))).toBe(false);
    expect(existsSync(path.join(tempHome, "workspaces", "DRY-1.json"))).toBe(false);
  });

  it("does not fetch mirrors implicitly", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;
    await runCli(["init"]);

    const alpha = await createManagedRepoFixture({ defaultBranch: "main" });
    await runCli(["repo", "add", alpha.tempRepo]);
    const cachedCommit = await currentCommit(alpha.tempRepo);
    const repoId = localRepoId(alpha.tempRemote);

    // Advance the source remote after repo add.
    await commitFile(alpha.tempRepo, "new-upstream.txt", "upstream\n", "upstream commit");
    await pushBranch(alpha.tempRepo, "origin", "main");
    const remoteCommit = await currentCommit(alpha.tempRepo);
    expect(remoteCommit).not.toBe(cachedCommit);

    const exitCode = await runCli(["new", "NOFETCH-1", "--repo", repoId]);
    expect(exitCode).toBe(0);

    const worktreePath = path.join(
      tempHome,
      "worktrees",
      "NOFETCH-1",
      path.basename(alpha.tempRepo)
    );
    expect(await currentCommit(worktreePath)).toBe(cachedCommit);
  });

  it("produces identical workspace data, manifest, and AGENTS.md semantics as create", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;
    await runCli(["init"]);

    const alpha = await createManagedRepoFixture({ defaultBranch: "main", repoName: "alpha" });
    await runCli(["repo", "add", alpha.tempRepo]);
    const repoId = localRepoId(alpha.tempRemote);

    const writeManifestSpy = vi.spyOn(WorkspaceManifest, "writeManifest");
    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(await runCli(["new", "CORE-NEW", "--repo", repoId, "--json"])).toBe(0);
    const newOut = JSON.parse(String(infoSpy.mock.calls[0]?.[0]));
    infoSpy.mockClear();

    expect(
      await runCli([
        "create",
        "--ticket",
        "CORE-CREATE",
        "--type",
        "feat",
        "--repo",
        repoId,
        "--json",
      ])
    ).toBe(0);
    const createOut = JSON.parse(String(infoSpy.mock.calls[0]?.[0]));

    expect(writeManifestSpy).toHaveBeenCalledTimes(2);
    expect(newOut.command).toBe("new");
    expect(createOut.command).toBe("create");
    expect(newOut.data.type).toBe(createOut.data.type);
    expect(newOut.data.worktrees[0]).toMatchObject({
      repoId: createOut.data.worktrees[0].repoId,
      repoName: createOut.data.worktrees[0].repoName,
      base: createOut.data.worktrees[0].base,
      baseSource: createOut.data.worktrees[0].baseSource,
      baseCommit: createOut.data.worktrees[0].baseCommit,
      branchDisposition: createOut.data.worktrees[0].branchDisposition,
      baseResolution: createOut.data.worktrees[0].baseResolution,
    });
  });

  it("registers new in help, describe, and JSON schema contract", async () => {
    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(await runCli(["new", "--help"])).toBe(0);
    expect(String(infoSpy.mock.calls[0]?.[0])).toContain(
      "outpost new <ticket> [--type <branch-type>] [--repo <id> ...] [--base <ref>] [--dry-run] [--json]"
    );

    infoSpy.mockClear();
    expect(await runCli(["describe", "new", "--json"])).toBe(0);
    const described = JSON.parse(String(infoSpy.mock.calls[0]?.[0]));
    expect(described.ok).toBe(true);
    expect(described.data).toMatchObject({
      usage: "new",
      mutation: true,
      interactive: true,
      json: true,
      dryRun: true,
      network: "none",
      retry: "inspect-before-retry",
    });
    expect(described.data.inputSchema.properties.arguments.required).toEqual(["ticket"]);
    expect(described.data.inputSchema.properties.options.required).toEqual(["--repo"]);
  });
});

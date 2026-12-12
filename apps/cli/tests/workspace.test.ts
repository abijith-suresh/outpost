import { execFileSync } from "node:child_process";
import { chmodSync, rmSync, symlinkSync } from "node:fs";
import { NodeServices } from "@effect/platform-node";
import { Effect, Exit } from "effect";
import * as FileSystem from "effect/FileSystem";
import { describe, expect, it, vi } from "vitest";
import { runWorkspaceRemove } from "../src/commands/workspace-remove.ts";
import {
  type AgentsRemovalPrompt,
  makeAgentsRemovalPrompt,
  type PromptReadline,
} from "../src/commands/workspace-remove-prompt.ts";
import { AGENTS_MARKER_PREFIX, computeSha256 } from "../src/workspace-agents.ts";

import {
  cli,
  createManagedRepoFixture,
  createTempDir,
  existsSync,
  fail,
  localRepoId,
  mkdirSync,
  ok,
  path,
  preserved,
  readFileSync,
  readRegistry,
  runCli,
  setupAfterEach,
  snapshot,
  writeFileSync,
} from "./helpers.ts";

setupAfterEach();

type PromptScenario = "decline" | "empty" | "eof" | "sigint" | "rejection";

class RemovalPromptReadline implements PromptReadline {
  private readonly listeners = new Map<"SIGINT" | "close", Array<() => void>>();

  constructor(
    private readonly scenario: PromptScenario | "yes",
    private readonly onQuestion?: () => void
  ) {}

  once(event: "SIGINT" | "close", listener: () => void): void {
    const listeners = this.listeners.get(event) ?? [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
  }

  question(): Promise<string> {
    this.onQuestion?.();

    if (this.scenario === "eof" || this.scenario === "sigint") {
      queueMicrotask(() => this.emit(this.scenario === "eof" ? "close" : "SIGINT"));
      return new Promise(() => undefined);
    }

    if (this.scenario === "rejection") {
      return Promise.reject(new Error("simulated question rejection"));
    }

    return Promise.resolve(this.scenario === "yes" ? "yes" : this.scenario === "empty" ? "" : "no");
  }

  close(): void {
    this.emit("close");
  }

  private emit(event: "SIGINT" | "close"): void {
    const listeners = this.listeners.get(event) ?? [];
    this.listeners.delete(event);
    for (const listener of listeners) {
      listener();
    }
  }
}

function removalPrompt(
  scenario: PromptScenario | "yes",
  onQuestion?: () => void
): AgentsRemovalPrompt {
  return makeAgentsRemovalPrompt({
    createReadline: () => new RemovalPromptReadline(scenario, onQuestion),
  });
}

function managedAgentsContent(body: string): string {
  return `${AGENTS_MARKER_PREFIX}${computeSha256(body)} -->\n${body}`;
}

async function initializedHome(home = createTempDir("outpost-test-")) {
  process.env.OUTPOST_HOME = home;
  await runCli(["init"]);
  return home;
}

/** Adds one managed repository per entry and returns its registry record. */
async function addRepos(home: string, ...repoNames: Array<string | undefined>) {
  const ids: string[] = [];
  for (const repoName of repoNames) {
    const source = await createManagedRepoFixture({ defaultBranch: "main", repoName });
    expect(await runCli(["repo", "add", source.tempRepo])).toBe(0);
    ids.push(localRepoId(source.tempRemote));
  }
  const { repos } = readRegistry(home);
  return ids.map((id) => repos.find((repo) => repo.id === id) as (typeof repos)[number]);
}

async function create(ticket: string, ...repoIds: string[]) {
  const repoArgs = repoIds.flatMap((id) => ["--repo", id]);
  expect(await runCli(["create", "--ticket", ticket, "--type", "feat", ...repoArgs])).toBe(0);
}

/** An initialized home with one managed repository and one created workspace. */
async function workspaceFixture(ticket: string, home?: string) {
  const tempHome = await initializedHome(home);
  const [repo] = await addRepos(tempHome, undefined);
  await create(ticket, repo.id);
  const ticketDirectory = path.join(tempHome, "worktrees", ticket);
  return {
    agentsPath: path.join(ticketDirectory, "AGENTS.md"),
    branch: `feat/${ticket}`,
    lockPath: path.join(tempHome, "workspaces", `.${ticket.toLowerCase()}.lock`),
    managedRepoPath: repo.managedRepoPath,
    manifestPath: path.join(tempHome, "workspaces", `${ticket}.json`),
    repo,
    tempHome,
    ticket,
    ticketDirectory,
    worktreePath: path.join(ticketDirectory, repo.name),
  };
}
type WorkspaceFixture = Awaited<ReturnType<typeof workspaceFixture>>;

function editManifest(manifestPath: string, edit: (manifest: Record<string, unknown>) => void) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  edit(manifest);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

function worktreeList(managedRepoPath: string) {
  return execFileSync("git", ["--git-dir", managedRepoPath, "worktree", "list", "--porcelain"], {
    encoding: "utf8",
  });
}

function captureLog() {
  const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  return () => spy.mock.calls.map((call) => String(call[0])).join("\n");
}

function captureError() {
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  return () => spy.mock.calls.map((call) => String(call[0])).join("\n");
}

async function runInteractiveWorkspaceRemove(ticket: string, prompt: AgentsRemovalPrompt) {
  return Effect.runPromise(
    Effect.exit(
      runWorkspaceRemove(ticket, {
        interactive: true,
        promptAgentsRemovalConsent: prompt,
      }).pipe(Effect.provide(NodeServices.layer))
    )
  );
}

function expectWorkspaceIntact(fixture: WorkspaceFixture, agentsContent: string) {
  expect(readFileSync(fixture.agentsPath, "utf8")).toBe(agentsContent);
  expect(existsSync(fixture.manifestPath)).toBe(true);
  expect(existsSync(fixture.ticketDirectory)).toBe(true);
  expect(existsSync(fixture.worktreePath)).toBe(true);
  expect(existsSync(fixture.lockPath)).toBe(false);
  expect(() =>
    execFileSync("git", [
      "--git-dir",
      fixture.managedRepoPath,
      "show-ref",
      "--verify",
      "--quiet",
      `refs/heads/${fixture.branch}`,
    ])
  ).not.toThrow();
  expect(worktreeList(fixture.managedRepoPath)).toContain(`worktree ${fixture.worktreePath}`);
}

function installFailingGitShim(tempHome: string, failure: "status" | "worktree-remove") {
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const binDirectory = path.join(tempHome, "bin");
  const shimPath = path.join(binDirectory, "git");
  mkdirSync(binDirectory, { recursive: true });
  writeFileSync(
    shimPath,
    `#!/bin/sh
if [ "$OUTPOST_TEST_GIT_FAILURE" = "status" ]; then
  for arg in "$@"; do
    if [ "$arg" = "status" ]; then
      exit 42
    fi
  done
fi
if [ "$OUTPOST_TEST_GIT_FAILURE" = "worktree-remove" ]; then
  previous=""
  for arg in "$@"; do
    if [ "$previous" = "worktree" ] && [ "$arg" = "remove" ]; then
      exit 43
    fi
    previous="$arg"
  done
fi
exec "${realGit}" "$@"
`
  );
  chmodSync(shimPath, 0o755);
  process.env.PATH = `${binDirectory}:${process.env.PATH ?? ""}`;
  process.env.OUTPOST_TEST_GIT_FAILURE = failure;
}

describe("workspace show and list", () => {
  it("prints workspace show output", async () => {
    const f = await workspaceFixture("SHOW-123");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(await runCli(["workspace", "show", "SHOW-123"])).toBe(0);
    const calls = log.mock.calls.map((call) => call[0]);
    expect(calls.slice(0, 5)).toEqual([
      "outpost workspace show",
      "ticket: SHOW-123",
      `workspace directory: ${f.ticketDirectory}`,
      "type: feat",
      "branch: feat/SHOW-123",
    ]);
    // calls[5] is "created at: ..." (timestamp varies)
    expect(calls.slice(6, 8)).toEqual(["workspace path: SHOW-123", "status: ready"]);
    // calls[8] is "manifest: ..."
    expect(calls.slice(9, 13)).toEqual([
      "worktrees: 1",
      `- ${f.repo.name} (id: ${f.repo.id})`,
      `  path: ${f.worktreePath}`,
      "  base: main",
    ]);
  });

  it("prints workspace show output as json", async () => {
    const f = await workspaceFixture("SHOW-JSON-456");
    const output = captureLog();

    expect(await runCli(["workspace", "show", "SHOW-JSON-456", "--json"])).toBe(0);
    expect(JSON.parse(output())).toMatchObject({
      ok: true,
      exitCode: 0,
      command: "workspace show",
      data: { ticket: "SHOW-JSON-456", status: "ready", worktrees: [{ name: f.repo.name }] },
    });
  });

  it("prints workspace list output", async () => {
    const home = await initializedHome();
    const [alpha, beta] = await addRepos(home, undefined, undefined);
    await create("LIST-123", alpha.id);
    await create("LIST-456", beta.id);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(await runCli(["workspace", "list"])).toBe(0);
    const calls = log.mock.calls.map((call) => call[0]);
    expect(calls.slice(0, 2)).toEqual(["outpost workspace list", "workspaces: 2"]);
    expect(calls[2]).toContain("- LIST-123 [ready]");
    expect(calls.slice(3, 6)).toEqual([
      `  workspace directory: ${path.join(home, "worktrees", "LIST-123")}`,
      "  type: feat",
      "  branch: feat/LIST-123",
    ]);
    // calls[6] is "  created at: ..." (timestamp varies)
    expect(calls[7]).toBe("  worktrees: 1");
    expect(calls[8]).toContain("- LIST-456");
  });

  it("prints workspace list output as json", async () => {
    await workspaceFixture("LIST-JSON-789");
    const output = captureLog();

    expect(await runCli(["workspace", "list", "--json"])).toBe(0);
    expect(JSON.parse(output())).toMatchObject({
      ok: true,
      exitCode: 0,
      command: "workspace list",
      data: { workspaces: [{ ticket: "LIST-JSON-789", status: "ready", worktreeCount: 1 }] },
    });
  });

  it.each(["show", "remove"])("workspace %s reports an unknown ticket", async (command) => {
    await initializedHome();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await runCli(["workspace", command, "missing"])).toBe(1);
    expect(error).toHaveBeenNthCalledWith(1, "Unknown workspace ticket: missing");
  });

  it.each(["show", "remove"])(
    "workspace %s rejects path traversal before touching outside worktrees",
    async (command) => {
      const home = await initializedHome();
      const sentinel = path.join(home, "repos", "keep.txt");
      writeFileSync(sentinel, "keep\n");
      const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

      expect(await runCli(["workspace", command, "../repos"])).toBe(1);
      expect(error).toHaveBeenNthCalledWith(1, "--ticket may not contain path separators.");
      expect(log).not.toHaveBeenCalled();
      expect(readFileSync(sentinel, "utf8")).toBe("keep\n");
    }
  );

  it("shows a corrupt manifest as invalid without inferring directory contents", async () => {
    const home = await initializedHome();
    const ticketDirectory = path.join(home, "worktrees", "CORRUPT-SHOW");
    mkdirSync(ticketDirectory, { recursive: true });
    writeFileSync(path.join(ticketDirectory, "not-a-worktree"), "keep\n");
    writeFileSync(path.join(home, "workspaces", "CORRUPT-SHOW.json"), "{invalid json");
    const output = captureLog();

    expect(await runCli(["workspace", "show", "CORRUPT-SHOW"])).toBe(0);
    expect(output()).toContain("status: invalid");
    expect(output()).toContain("diagnostic:");
    expect(output()).not.toContain("not-a-worktree");
  });

  it("reports missing status when manifest exists but worktree directory is missing", async () => {
    const f = await workspaceFixture("MISSING-123");
    rmSync(f.ticketDirectory, { recursive: true, force: true });
    const output = captureLog();

    expect(await runCli(["workspace", "list"])).toBe(0);
    expect(output()).toContain("- MISSING-123 [missing]");
  });

  it("prioritizes invalid ownership over an earlier missing worktree", async () => {
    const home = await initializedHome();
    const [alpha, beta] = await addRepos(home, undefined, undefined);
    await create("STATUS-PRIORITY", alpha.id, beta.id);
    execFileSync("git", [
      "--git-dir",
      alpha.managedRepoPath,
      "worktree",
      "remove",
      path.join(home, "worktrees", "STATUS-PRIORITY", alpha.name),
    ]);
    const fakeManagedPath = path.join(home, "repos", "fake.git");
    execFileSync("git", ["init", "--bare", fakeManagedPath]);
    editManifest(path.join(home, "workspaces", "STATUS-PRIORITY.json"), (manifest) => {
      (manifest.repositories as Array<{ managedPath: string }>)[1].managedPath = path.relative(
        path.join(home, "repos"),
        fakeManagedPath
      );
    });
    const output = captureLog();

    expect(await runCli(["workspace", "list"])).toBe(0);
    expect(output()).toContain("- STATUS-PRIORITY [invalid]");
  });

  it("reports unmanaged status for ticket directory without manifest", async () => {
    const home = await initializedHome();
    const unmanagedDir = path.join(home, "worktrees", "UNMANAGED-123");
    mkdirSync(unmanagedDir, { recursive: true });
    writeFileSync(path.join(unmanagedDir, "not-a-worktree.txt"), "keep\n");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const output = () => log.mock.calls.map((call) => call[0]).join("\n");

    expect(await runCli(["workspace", "list"])).toBe(0);
    expect(output()).toContain("- UNMANAGED-123 [unmanaged]");
    expect(output()).toContain("worktrees: 0");
    expect(output()).toContain("directory contents are not treated");

    log.mockClear();
    expect(await runCli(["workspace", "show", "UNMANAGED-123"])).toBe(0);
    expect(output()).toContain("status: unmanaged");
    expect(output()).toContain("worktrees: 0");
    expect(output()).not.toContain("not-a-worktree.txt");
  });

  it("list reports a corrupt manifest as invalid and continues with valid manifests", async () => {
    const f = await workspaceFixture("GOOD-123");
    writeFileSync(path.join(f.tempHome, "workspaces", "BAD-123.json"), "{not json at all");
    const output = captureLog();

    expect(await runCli(["workspace", "list"])).toBe(0);
    expect(output()).toContain("- BAD-123 [invalid]");
    expect(output()).toContain("diagnostic:");
    expect(output()).toContain("- GOOD-123 [ready]");
  });
});

describe("unsupported manifest formats", () => {
  it("reports unversioned, older and newer manifests and refuses every mutation that could orphan them", async () => {
    const f = await workspaceFixture("OLD-FORMAT");
    const current = JSON.parse(readFileSync(f.manifestPath, "utf8"));
    for (const [version, label] of [
      [undefined, "an unversioned format"],
      [7, "format version 7"],
      [9, "format version 9"],
    ] as const) {
      writeFileSync(f.manifestPath, `${JSON.stringify({ ...current, version }, null, 2)}\n`);
      const before = {
        ...snapshot(path.join(f.tempHome, "workspaces")),
        ...snapshot(f.ticketDirectory),
      };
      const registryBytes = readFileSync(path.join(f.tempHome, "repos.json"), "utf8");
      const listed = (await ok("workspace", "list")).workspaces;
      expect(listed).toEqual([expect.objectContaining({ ticket: f.ticket, status: "invalid" })]);
      expect(listed[0].diagnostics[0]).toContain(label);
      expect((await ok("workspace", "show", f.ticket)).status).toBe("invalid");
      const resumed = await cli("workspace", "resume", f.ticket);
      expect(resumed.envelope.data.status, resumed.diagnostic).toBe("not-ready");
      expect(JSON.stringify(resumed.envelope.data.diagnostics)).toContain(label);
      const doctor = await cli("doctor");
      expect(doctor.envelope.data.workspaceHealth, doctor.diagnostic).toEqual([
        { ticket: f.ticket, status: "invalid" },
      ]);

      const removal = await fail("workspace", "remove", f.ticket);
      expect(removal.message).toContain(label);
      expect(removal.reason).toBe("invalid-state");
      expect((await fail("repo", "remove", f.repo.id)).message).toContain("could not be inspected");
      expect(
        (await fail("create", "--ticket", f.ticket, "--type", "feat", "--repo", f.repo.id)).message
      ).toContain("already exists");
      preserved(before);
      expect(readFileSync(path.join(f.tempHome, "repos.json"), "utf8")).toBe(registryBytes);
      expect(worktreeList(f.managedRepoPath)).toContain(f.worktreePath);
    }
  });
});

describe("workspace remove", () => {
  it("shows and removes a workspace, pruning Git metadata and preserving its branch", async () => {
    const f = await workspaceFixture("REMOVE-123");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(await runCli(["workspace", "show", f.ticket])).toBe(0);
    const shown = log.mock.calls.map((call) => call[0]).join("\n");
    expect(shown).toContain("ticket: REMOVE-123");
    expect(shown).toContain("type: feat");
    expect(shown).toContain("branch: feat/REMOVE-123");
    expect(shown).toContain("status: ready");

    log.mockClear();
    expect(await runCli(["workspace", "remove", f.ticket])).toBe(0);
    expect(log.mock.calls.slice(0, 4).map((call) => call[0])).toEqual([
      "outpost workspace remove",
      "ticket: REMOVE-123",
      `workspace directory: ${f.ticketDirectory}`,
      "status: success",
    ]);
    expect(existsSync(f.ticketDirectory)).toBe(false);
    expect(existsSync(f.manifestPath)).toBe(false);
    expect(existsSync(f.lockPath)).toBe(false);
    expect(existsSync(path.join(f.tempHome, ".mutation.lock"))).toBe(false);
    expect(worktreeList(f.managedRepoPath)).not.toContain("REMOVE-123");
    expect(
      execFileSync("git", ["--git-dir", f.managedRepoPath, "branch"], { encoding: "utf8" })
    ).toContain("feat/REMOVE-123");
  });

  it("prints workspace remove output as json", async () => {
    const f = await workspaceFixture("REMOVE-JSON-456");
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(await runCli(["workspace", "remove", f.ticket, "--json"])).toBe(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      ok: true,
      exitCode: 0,
      command: "workspace remove",
      data: { ticket: f.ticket, ticketDirectory: f.ticketDirectory, status: "success" },
    });
    expect(existsSync(f.ticketDirectory)).toBe(false);
  });

  it("returns an error when workspace remove is missing the ticket", async () => {
    await initializedHome();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await runCli(["workspace", "remove"])).toBe(1);
    expect(error).toHaveBeenNthCalledWith(
      1,
      "Usage: outpost workspace remove <ticket> [--dry-run] [--json]"
    );
  });

  it("prunes the correct mirror when registry repos share a short name", async () => {
    const home = await initializedHome();
    const [, second] = await addRepos(home, "shared-repo", "shared-repo");
    await create("REMOVE-SHARED-123", second.id);

    expect(await runCli(["workspace", "remove", "REMOVE-SHARED-123"])).toBe(0);
    expect(worktreeList(second.managedRepoPath)).not.toContain("REMOVE-SHARED-123");
  });

  it("matches worktree metadata through a symlinked Outpost home", async () => {
    const root = createTempDir("outpost-linked-home-");
    const realHome = path.join(root, "real-home");
    const linkedHome = path.join(root, "linked-home");
    mkdirSync(realHome, { recursive: true });
    symlinkSync(realHome, linkedHome, "dir");
    const f = await workspaceFixture("REMOVE-LINKED-123", linkedHome);

    expect(await runCli(["workspace", "remove", f.ticket])).toBe(0);
    expect(worktreeList(f.managedRepoPath)).not.toContain("REMOVE-LINKED-123");
  });

  it("refuses removal when the managed repo directory is missing", async () => {
    const f = await workspaceFixture("REMOVE-123");
    rmSync(f.managedRepoPath, { recursive: true, force: true });
    const error = captureError();

    expect(await runCli(["workspace", "remove", f.ticket])).toBe(1);
    expect(error()).toContain("Cannot establish cleanliness");
    expect(existsSync(f.ticketDirectory)).toBe(true);
    expect(existsSync(f.manifestPath)).toBe(true);
  });

  it("rejects a manifest whose workspacePath targets another ticket directory", async () => {
    const f = await workspaceFixture("WRONG-WORKSPACE-PATH");
    const otherDirectory = path.join(f.tempHome, "worktrees", "OTHER-TICKET");
    const sentinelPath = path.join(otherDirectory, "keep.txt");
    mkdirSync(otherDirectory, { recursive: true });
    writeFileSync(sentinelPath, "keep\n");
    editManifest(f.manifestPath, (manifest) => {
      manifest.workspacePath = "OTHER-TICKET";
    });
    const error = captureError();

    expect(await runCli(["workspace", "remove", f.ticket])).toBe(1);
    expect(error()).toContain("does not resolve to the expected ticket directory");
    expect(existsSync(f.ticketDirectory)).toBe(true);
    expect(readFileSync(sentinelPath, "utf8")).toBe("keep\n");
    expect(existsSync(f.manifestPath)).toBe(true);
  });

  it("rejects a workspacePath symlink escape before cleanup", async () => {
    const f = await workspaceFixture("WORKSPACE-SYMLINK");
    const outsideDirectory = createTempDir("outpost-outside-workspace-");
    const sentinelPath = path.join(outsideDirectory, "keep.txt");
    writeFileSync(sentinelPath, "keep\n");
    symlinkSync(outsideDirectory, path.join(f.tempHome, "worktrees", "escape-link"), "dir");
    editManifest(f.manifestPath, (manifest) => {
      manifest.workspacePath = "escape-link";
    });
    const error = captureError();

    expect(await runCli(["workspace", "remove", f.ticket])).toBe(1);
    expect(error()).toContain("Path must remain within");
    expect(existsSync(f.ticketDirectory)).toBe(true);
    expect(readFileSync(sentinelPath, "utf8")).toBe("keep\n");
    expect(existsSync(f.manifestPath)).toBe(true);
  });

  it("rejects a ticket directory symlink to another workspace", async () => {
    const home = await initializedHome();
    const [alpha, beta] = await addRepos(home, undefined, undefined);
    await create("SOURCE-TICKET", alpha.id);
    await create("TARGET-TICKET", beta.id);
    const sourceDirectory = path.join(home, "worktrees", "SOURCE-TICKET");
    const targetDirectory = path.join(home, "worktrees", "TARGET-TICKET");
    const sentinelPath = path.join(targetDirectory, "keep.txt");
    writeFileSync(sentinelPath, "keep\n");
    rmSync(sourceDirectory, { recursive: true, force: true });
    symlinkSync(targetDirectory, sourceDirectory, "dir");
    const error = captureError();

    expect(await runCli(["workspace", "remove", "SOURCE-TICKET"])).toBe(1);
    expect(error()).toContain("does not resolve to the expected ticket directory");
    expect(readFileSync(sentinelPath, "utf8")).toBe("keep\n");
    expect(existsSync(path.join(home, "workspaces", "SOURCE-TICKET.json"))).toBe(true);
  });

  it("rejects a managed repository symlink escape before cleanup", async () => {
    const f = await workspaceFixture("SYMLINK-ESCAPE");
    const outsideManagedPath = path.join(createTempDir("outpost-outside-managed-"), "outside.git");
    mkdirSync(outsideManagedPath, { recursive: true });
    rmSync(f.managedRepoPath, { recursive: true, force: true });
    symlinkSync(outsideManagedPath, f.managedRepoPath, "dir");
    const error = captureError();

    expect(await runCli(["workspace", "remove", f.ticket])).toBe(1);
    expect(error()).toContain("Path must remain within");
    expect(existsSync(f.worktreePath)).toBe(true);
    expect(existsSync(f.manifestPath)).toBe(true);
  });

  it("rejects a worktree symlink escape before cleanup", async () => {
    const f = await workspaceFixture("WORKTREE-SYMLINK");
    execFileSync("git", ["--git-dir", f.managedRepoPath, "worktree", "remove", f.worktreePath]);
    const outsideDirectory = createTempDir("outpost-outside-worktree-");
    const sentinelPath = path.join(outsideDirectory, "keep.txt");
    writeFileSync(sentinelPath, "keep\n");
    symlinkSync(outsideDirectory, f.worktreePath, "dir");
    const error = captureError();

    expect(await runCli(["workspace", "remove", f.ticket])).toBe(1);
    expect(error()).toContain("Path must remain within");
    expect(readFileSync(sentinelPath, "utf8")).toBe("keep\n");
    expect(existsSync(f.manifestPath)).toBe(true);
  });

  it("refuses dirty worktrees and releases its locks", async () => {
    const f = await workspaceFixture("DIRTY-123");
    writeFileSync(path.join(f.worktreePath, "uncommitted.txt"), "dirty\n");
    const error = captureError();

    expect(await runCli(["workspace", "remove", f.ticket])).toBe(1);
    expect(error()).toContain("uncommitted changes");
    expect(readFileSync(path.join(f.worktreePath, "uncommitted.txt"), "utf8")).toBe("dirty\n");
    expect(existsSync(f.manifestPath)).toBe(true);
    expect(existsSync(f.lockPath)).toBe(false);
    expect(existsSync(path.join(f.tempHome, ".mutation.lock"))).toBe(false);
  });

  it("mismatched worktree ownership stops removal", async () => {
    const home = await initializedHome();
    const [alpha, beta] = await addRepos(home, undefined, undefined);
    await create("MISMATCH-123", alpha.id);
    editManifest(path.join(home, "workspaces", "MISMATCH-123.json"), (manifest) => {
      const [member] = manifest.repositories as Array<Record<string, unknown>>;
      member.managedPath = path.relative(path.join(home, "repos"), beta.managedRepoPath);
    });
    const error = captureError();

    expect(await runCli(["workspace", "remove", "MISMATCH-123"])).toBe(1);
    expect(error()).toContain("ownership mismatch");
  });

  it("errors clearly when manifest is missing for managed removal", async () => {
    const f = await workspaceFixture("NO-MANIFEST-123");
    rmSync(f.manifestPath);
    const error = captureError();

    expect(await runCli(["workspace", "remove", f.ticket])).toBe(1);
    expect(error()).toContain("unmanaged");
    expect(existsSync(f.worktreePath)).toBe(true);
  });

  it("refuses cleanup when git status fails", async () => {
    const f = await workspaceFixture("STATUS-FAILURE");
    installFailingGitShim(f.tempHome, "status");
    const error = captureError();

    expect(await runCli(["workspace", "remove", f.ticket])).toBe(1);
    expect(error()).toContain("Failed to establish cleanliness");
    expect(existsSync(f.ticketDirectory)).toBe(true);
    expect(existsSync(f.manifestPath)).toBe(true);
  });

  it("returns partial status and preserves AGENTS.md and manifest when git worktree cleanup fails", async () => {
    const f = await workspaceFixture("CLEANUP-FAILURE");
    const agentsContent = readFileSync(f.agentsPath, "utf8");
    installFailingGitShim(f.tempHome, "worktree-remove");
    const output = captureLog();

    expect(await runCli(["workspace", "remove", f.ticket])).toBe(1);
    expect(output()).toContain("status: partial");
    expect(output()).toContain("git exited with status 43");
    expect(readFileSync(f.agentsPath, "utf8")).toBe(agentsContent);
    expect(existsSync(f.worktreePath)).toBe(true);
    expect(existsSync(f.manifestPath)).toBe(true);
  });

  it("deletes generated AGENTS.md but preserves residual entries and the manifest as a partial result", async () => {
    const f = await workspaceFixture("RESIDUAL-REMOVE");
    const residualPath = path.join(f.ticketDirectory, "keep.txt");
    writeFileSync(residualPath, "keep\n");
    const output = captureLog();

    expect(await runCli(["workspace", "remove", f.ticket])).toBe(1);
    expect(output()).toContain("status: partial");
    expect(output()).toContain("residual entries");
    expect(readFileSync(residualPath, "utf8")).toBe("keep\n");
    expect(existsSync(f.agentsPath)).toBe(false);
    expect(existsSync(f.manifestPath)).toBe(true);
  });

  it("deletes an unchanged generated AGENTS.md before deleting the manifest", async () => {
    const f = await workspaceFixture("ORDER-001");
    const removals: Array<string> = [];

    const exit = await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const trackingFs = {
          ...fs,
          remove: (
            filePath: string,
            options?: {
              readonly recursive?: boolean | undefined;
              readonly force?: boolean | undefined;
            }
          ) => {
            if (filePath === f.agentsPath || filePath === f.manifestPath) removals.push(filePath);
            return fs.remove(filePath, options);
          },
        };

        return yield* Effect.exit(
          runWorkspaceRemove(f.ticket, { interactive: false }).pipe(
            Effect.provideService(FileSystem.FileSystem, trackingFs)
          )
        );
      }).pipe(Effect.provide(NodeServices.layer))
    );

    expect(Exit.isSuccess(exit)).toBe(true);
    expect(removals).toEqual([f.agentsPath, f.manifestPath]);
    expect(existsSync(f.agentsPath)).toBe(false);
    expect(existsSync(f.ticketDirectory)).toBe(false);
    expect(existsSync(f.manifestPath)).toBe(false);
  });

  it("continues removal when AGENTS.md remains missing", async () => {
    const f = await workspaceFixture("MISSING-AGENT-001");
    rmSync(f.agentsPath);

    expect(await runCli(["workspace", "remove", f.ticket])).toBe(0);
    expect(existsSync(f.ticketDirectory)).toBe(false);
  });

  it.each([
    ["modified", `${AGENTS_MARKER_PREFIX}${"0".repeat(64)} -->\n# changed\n`],
    ["foreign", "# foreign workspace instructions\n"],
  ])("interactive Yes removes an unchanged %s file", async (kind, content) => {
    const f = await workspaceFixture(`CONSENT-YES-${kind.toUpperCase()}`);
    writeFileSync(f.agentsPath, content);

    const exit = await runInteractiveWorkspaceRemove(f.ticket, removalPrompt("yes"));

    expect(Exit.isSuccess(exit)).toBe(true);
    if (Exit.isSuccess(exit)) expect(exit.value.exitCode ?? 0).toBe(0);
    expect(existsSync(f.ticketDirectory)).toBe(false);
    expect(existsSync(f.manifestPath)).toBe(false);
  });

  it.each([
    ["decline", "decline"],
    ["empty", "empty"],
    ["EOF", "eof"],
    ["SIGINT", "sigint"],
    ["question rejection", "rejection"],
  ] as const)(
    "%s leaves every workspace artifact and Git registration intact",
    async (_label, scenario) => {
      const f = await workspaceFixture(`CANCEL-${scenario.toUpperCase()}`);
      const agentsContent = "# foreign workspace instructions\n";
      writeFileSync(f.agentsPath, agentsContent);

      const exit = await runInteractiveWorkspaceRemove(f.ticket, removalPrompt(scenario));

      expect(Exit.isFailure(exit)).toBe(true);
      expectWorkspaceIntact(f, agentsContent);
    }
  );

  it.each([
    [
      "non-interactive",
      "modified",
      `${AGENTS_MARKER_PREFIX}${"0".repeat(64)} -->\n# changed\n`,
      [],
    ],
    ["JSON", "foreign", "# foreign workspace instructions\n", ["--json"]],
  ])("%s removal refuses %s AGENTS.md before teardown", async (_mode, kind, content, extra) => {
    const f = await workspaceFixture(`NI-${kind.toUpperCase()}-001`);
    writeFileSync(f.agentsPath, content);

    expect(await runCli(["workspace", "remove", f.ticket, ...extra])).toBe(1);
    expectWorkspaceIntact(f, content);
  });

  it("preserves a different correctly hashed file created after approval", async () => {
    const f = await workspaceFixture("EXACT-APPROVAL-001");
    writeFileSync(f.agentsPath, "# approved foreign file\n");
    const replacement = managedAgentsContent("# replacement renderer\n");

    const exit = await runInteractiveWorkspaceRemove(
      f.ticket,
      removalPrompt("yes", () => writeFileSync(f.agentsPath, replacement))
    );

    expect(Exit.isSuccess(exit)).toBe(true);
    if (Exit.isSuccess(exit)) {
      expect(exit.value.exitCode).toBe(1);
      expect(exit.value.data.status).toBe("partial");
      expect(exit.value.data.diagnostics).toContain(
        `AGENTS.md at ${f.agentsPath} changed after approval. Preserving file; manifest retained for retry.`
      );
    }
    expect(readFileSync(f.agentsPath, "utf8")).toBe(replacement);
    expect(existsSync(f.manifestPath)).toBe(true);
    expect(existsSync(f.ticketDirectory)).toBe(true);
    expect(existsSync(f.worktreePath)).toBe(false);
  });
});

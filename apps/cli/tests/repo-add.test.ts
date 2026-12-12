import { execFileSync } from "node:child_process";
import { renameSync, symlinkSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { describe, expect, it, vi } from "vitest";

import {
  addGitRemote,
  createTempDir,
  GIT_STDERR_SENTINEL,
  GIT_STDOUT_SENTINEL,
  initBareGitRepo,
  initGitRepo,
  installNoisyGitShim,
  localManagedRepoPath,
  localRepoId,
  localTransportUrl,
  mkdirSync,
  noisyGitLine,
  path,
  readFileSync,
  readRegistry,
  runCli,
  setupAfterEach,
  writeFileSync,
} from "./helpers.ts";

setupAfterEach();

async function initializedHome() {
  const home = createTempDir("outpost-test-");
  process.env.OUTPOST_HOME = home;
  await runCli(["init"]);
  return home;
}

/** A non-bare source repository with one empty bare remote per name. */
async function sourceWithRemotes(...names: string[]) {
  const repo = createTempDir("outpost-repo-");
  await initGitRepo(repo);
  const remotes: Record<string, string> = {};
  for (const name of names) {
    remotes[name] = createTempDir(`outpost-${name}-remote-`);
    await initBareGitRepo(remotes[name]);
    await addGitRemote(repo, name, remotes[name]);
  }
  return { repo, remotes };
}

describe("repo add", () => {
  it("imports the source remote into the managed store and updates the record on re-add", async () => {
    const home = await initializedHome();
    const { repo, remotes } = await sourceWithRemotes("origin");
    const remote = remotes.origin;
    const managedRepoPath = localManagedRepoPath(home, remote);
    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(await runCli(["repo", "add", repo])).toBe(0);
    expect(infoSpy.mock.calls.map((call) => call[0])).toEqual([
      "outpost repo add",
      `source repo path: ${repo}`,
      "remote name: origin",
      `remote url: ${localTransportUrl(remote)}`,
      `repo name: ${path.basename(remote)}`,
      `managed repo path: ${managedRepoPath}`,
      "action: cloned",
      "registry action: created",
      "ready: true",
    ]);
    const registry = JSON.parse(readFileSync(path.join(home, "repos.json"), "utf8"));
    expect(registry).not.toHaveProperty("version");
    expect(registry.repos).toHaveLength(1);
    expect(registry.repos[0]).toMatchObject({
      id: localRepoId(remote),
      managedRepoPath,
      name: path.basename(remote),
      remoteName: "origin",
      remoteUrl: localTransportUrl(remote),
      sourceRepoPath: repo,
    });

    infoSpy.mockClear();
    expect(await runCli(["repo", "add", repo])).toBe(0);
    expect(infoSpy.mock.calls.slice(6).map((call) => call[0])).toEqual([
      "action: fetched",
      "registry action: updated",
      "ready: true",
    ]);
    expect(readRegistry(home).repos).toHaveLength(1);
  });

  it("prints repo add output as json", async () => {
    await initializedHome();
    const { repo } = await sourceWithRemotes("origin");
    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(await runCli(["repo", "add", repo, "--json"])).toBe(0);
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(infoSpy.mock.calls[0]?.[0]))).toMatchObject({
      ok: true,
      exitCode: 0,
      command: "repo add",
      data: { action: "cloned", registryAction: "created", ready: true },
    });
  });

  it("supports source repository and remote paths containing spaces", async () => {
    const home = await initializedHome();
    const root = createTempDir("outpost-spaced-paths-");
    const repo = path.join(root, "Source Repository");
    const remote = path.join(root, "Remote Repositories", "Repo Name.git");
    mkdirSync(repo, { recursive: true });
    mkdirSync(path.dirname(remote), { recursive: true });
    await initBareGitRepo(remote);
    await initGitRepo(repo);
    await addGitRemote(repo, "origin", remote);

    expect(await runCli(["repo", "add", repo])).toBe(0);
    expect(readRegistry(home).repos[0]).toMatchObject({
      id: localRepoId(remote),
      name: "Repo Name",
      sourceRepoPath: repo,
    });
  });

  it("rejects percent-encoded controls before cloning or registry writes", async () => {
    const home = await initializedHome();
    const repo = createTempDir("outpost-repo-");
    await initGitRepo(repo);
    await addGitRemote(repo, "origin", "https://example.com/group/repo%0Aname.git");
    const registryPath = path.join(home, "repos.json");
    const registryBefore = readFileSync(registryPath, "utf8");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await runCli(["repo", "add", repo])).toBe(1);
    expect(errorSpy.mock.calls[0]?.[0]).toContain(
      "repository id may not contain ASCII control characters."
    );
    expect(readFileSync(registryPath, "utf8")).toBe(registryBefore);
  });

  it("returns an error when repo add is run before init", async () => {
    const home = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = home;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await runCli(["repo", "add", createTempDir("outpost-repo-")])).toBe(1);
    expect(errorSpy.mock.calls).toEqual([[`Outpost is not initialized at ${home}`]]);
  });

  it("returns captured git clone diagnostics in one json error document", async () => {
    await initializedHome();
    const { repo } = await sourceWithRemotes("origin");
    installNoisyGitShim("clone");
    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await runCli(["repo", "add", repo, "--json"])).toBe(1);
    expect(infoSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const output = JSON.parse(String(errorSpy.mock.calls[0]?.[0]));
    expect(output).toMatchObject({
      ok: false,
      command: "repo add",
      error: {
        code: "REPO_ADD_FAILED",
        message: expect.stringContaining("git clone --mirror failed for file://"),
      },
      exitCode: 1,
    });
    expect(output.error.message).toContain("(exit status 23)");
    expect(output.error.message).not.toContain(GIT_STDOUT_SENTINEL);
    expect(output.error.message).not.toContain(GIT_STDERR_SENTINEL);
    expect(output.error.diagnostics).toHaveLength(80);
    expect(output.error.diagnostics).toContainEqual({
      stream: "stdout",
      line: noisyGitLine(GIT_STDOUT_SENTINEL, 0),
    });
    expect(output.error.diagnostics).toContainEqual({
      stream: "stderr",
      line: noisyGitLine(GIT_STDERR_SENTINEL, 0),
    });
  }, 10_000);

  it("imports a selected remote from a multi-remote repository", async () => {
    const home = await initializedHome();
    const { repo, remotes } = await sourceWithRemotes("origin", "upstream");
    const managedRepoPath = localManagedRepoPath(home, remotes.upstream);
    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(await runCli(["repo", "add", repo, "--remote", "upstream"])).toBe(0);
    expect(infoSpy).toHaveBeenNthCalledWith(3, "remote name: upstream");
    expect(infoSpy).toHaveBeenNthCalledWith(
      4,
      `remote url: ${localTransportUrl(remotes.upstream)}`
    );
    expect(infoSpy).toHaveBeenNthCalledWith(6, `managed repo path: ${managedRepoPath}`);
    const { repos } = readRegistry(home);
    expect(repos).toHaveLength(1);
    expect(repos[0]).toMatchObject({
      managedRepoPath,
      remoteName: "upstream",
      remoteUrl: localTransportUrl(remotes.upstream),
    });
  });

  it.each([
    [
      [],
      "Repository has multiple remotes (origin, upstream). Use --remote <name> to choose which remote to import.",
    ],
    [["--remote", "missing"], "Unknown remote: missing. Available remotes: origin, upstream."],
  ])("refuses an ambiguous or unknown remote selection %j", async (extra, message) => {
    await initializedHome();
    const { repo } = await sourceWithRemotes("origin", "upstream");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await runCli(["repo", "add", repo, ...extra])).toBe(1);
    expect(errorSpy.mock.calls).toEqual([[message]]);
  });

  it("resolves a relative local remote for clone and stored metadata", async () => {
    const home = await initializedHome();
    const root = createTempDir("outpost-relative-");
    const repo = path.join(root, "source");
    const remote = path.join(root, "remotes", "Relative.git");
    mkdirSync(repo, { recursive: true });
    mkdirSync(path.dirname(remote), { recursive: true });
    await initBareGitRepo(remote);
    await initGitRepo(repo);
    await addGitRemote(repo, "origin", "../remotes/Relative.git");

    expect(await runCli(["repo", "add", repo])).toBe(0);
    expect(readRegistry(home).repos[0]).toMatchObject({
      id: localRepoId(remote),
      managedRepoPath: localManagedRepoPath(home, remote),
      name: "Relative",
      remoteUrl: localTransportUrl(remote),
    });
  });

  it("updates the mirror remote and preserves importedAt and managed path on re-add", async () => {
    const home = await initializedHome();
    const root = createTempDir("outpost-readd-");
    const repo = path.join(root, "source");
    const remote = path.join(root, "remotes", "Repo.git");
    const remoteLink = path.join(root, "links", "Repo.git");
    mkdirSync(repo, { recursive: true });
    mkdirSync(path.dirname(remote), { recursive: true });
    mkdirSync(path.dirname(remoteLink), { recursive: true });
    await initBareGitRepo(remote);
    symlinkSync(remote, remoteLink);
    await initGitRepo(repo);
    await addGitRemote(repo, "origin", remoteLink);
    await runCli(["repo", "add", repo]);

    const registryPath = path.join(home, "repos.json");
    const registry = JSON.parse(readFileSync(registryPath, "utf8"));
    const { importedAt, managedRepoPath: derivedManagedPath } = registry.repos[0];
    const preservedManagedPath = path.join(home, "repos", "legacy", "Repo.git");
    mkdirSync(path.dirname(preservedManagedPath), { recursive: true });
    renameSync(derivedManagedPath, preservedManagedPath);
    registry.repos[0].managedRepoPath = preservedManagedPath;
    writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`);
    execFileSync("git", ["remote", "set-url", "origin", pathToFileURL(remote).href], { cwd: repo });

    expect(await runCli(["repo", "add", repo])).toBe(0);
    const { repos } = readRegistry(home);
    expect(repos).toHaveLength(1);
    expect(repos[0]).toMatchObject({
      id: localRepoId(remote),
      importedAt,
      managedRepoPath: preservedManagedPath,
      remoteUrl: localTransportUrl(remote),
    });
    expect(
      execFileSync("git", ["remote", "get-url", "origin"], {
        cwd: preservedManagedPath,
        encoding: "utf8",
      }).trim()
    ).toBe(localTransportUrl(remote));
  });

  it.each([
    [
      ["repo", "add", "/tmp/repo", "--remote"],
      "Usage: outpost repo add <path> [--remote <name>]\n--remote requires a value.",
    ],
    [
      ["repo", "add", "/tmp/repo", "--remote", "origin", "--remote", "upstream"],
      "Usage: outpost repo add <path> [--remote <name>]\n--remote may only be provided once.",
    ],
    [["repo", "fetch"], "Usage: outpost repo fetch --all [--json]"],
    [["repo", "fetch", "alpha"], "Usage: outpost repo fetch --all [--json]"],
  ])("returns a usage error for %j", async (args, message) => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await runCli(args)).toBe(1);
    expect(errorSpy.mock.calls).toEqual([[message]]);
  });
});

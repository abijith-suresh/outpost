import { describe, expect, it, vi } from "vitest";

import {
  createManagedRepoFixture,
  createTempDir,
  existsSync,
  makeRepoRecord,
  mkdirSync,
  path,
  readRegistry,
  runCli,
  setupAfterEach,
  writeFileSync,
  writeRegistry,
} from "./helpers.ts";

setupAfterEach();

async function initializedHome() {
  const home = createTempDir("outpost-test-");
  process.env.OUTPOST_HOME = home;
  await runCli(["init"]);
  return home;
}

async function registeredRepo() {
  const home = await initializedHome();
  const source = await createManagedRepoFixture({ defaultBranch: "main" });
  await runCli(["repo", "add", source.tempRepo]);
  return { home, repo: readRegistry(home).repos[0] };
}

/** Writes an unversioned manifest whose single member points at `managedRepoPath`. */
function writeReferencingManifest(
  home: string,
  ticket: string,
  member: { id: string; name: string; managedRepoPath: string }
) {
  const manifest = {
    ticket,
    type: "feat",
    branch: `feat/${ticket}`,
    createdAt: new Date().toISOString(),
    workspacePath: ticket,
    repositories: [
      {
        id: member.id,
        name: member.name,
        base: "main",
        managedPath: path.relative(path.join(home, "repos"), member.managedRepoPath),
        worktreePath: member.name,
      },
    ],
  };
  writeFileSync(path.join(home, "workspaces", `${ticket}.json`), JSON.stringify(manifest, null, 2));
}

function captureError() {
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  return () => spy.mock.calls.map((call) => String(call[0])).join("\n");
}

describe("repo remove", () => {
  it("unregisters a repo while retaining its managed storage", async () => {
    const { home, repo } = await registeredRepo();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(await runCli(["repo", "remove", repo.id])).toBe(0);
    expect(log.mock.calls.slice(0, 6).map((call) => call[0])).toEqual([
      "outpost repo remove",
      `id: ${repo.id}`,
      `name: ${repo.name}`,
      `managed repo path: ${repo.managedRepoPath}`,
      `remote url: ${repo.remoteUrl}`,
      `source repo path: ${repo.sourceRepoPath}`,
    ]);
    expect(readRegistry(home).repos).toEqual([]);
    expect(existsSync(repo.managedRepoPath)).toBe(true);
  });

  it("prints repo remove output as json", async () => {
    const { repo } = await registeredRepo();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(await runCli(["repo", "remove", repo.id, "--json"])).toBe(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      ok: true,
      exitCode: 0,
      command: "repo remove",
      data: {
        id: repo.id,
        managedRepoPath: repo.managedRepoPath,
        remoteUrl: repo.remoteUrl,
        sourceRepoPath: repo.sourceRepoPath,
      },
    });
  });

  it("returns an error for unknown repo id", async () => {
    const home = await initializedHome();
    const managedRepoPath = path.join(home, "repos", "alpha.git");
    mkdirSync(managedRepoPath, { recursive: true });
    writeRegistry(home, [makeRepoRecord({ id: "alpha", managedRepoPath })]);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await runCli(["repo", "remove", "unknown-id"])).toBe(1);
    expect(error).toHaveBeenNthCalledWith(1, "Unknown repo id: unknown-id");
  });

  it.each([[[]], [["alpha", "unexpected"]]])(
    "returns a usage error for arguments %j",
    async (args) => {
      await initializedHome();
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

      expect(await runCli(["repo", "remove", ...args])).toBe(1);
      expect(error).toHaveBeenNthCalledWith(
        1,
        "Usage: outpost repo remove <id> [--dry-run] [--json]"
      );
    }
  );

  it("returns an error when repo remove is run before init", async () => {
    const home = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = home;
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await runCli(["repo", "remove", "alpha"])).toBe(1);
    expect(error).toHaveBeenNthCalledWith(1, `Outpost is not initialized at ${home}`);
  });

  it("blocks removal and names every workspace that references the repo", async () => {
    const { home, repo } = await registeredRepo();
    writeReferencingManifest(home, "WS-A", repo);
    writeReferencingManifest(home, "WS-B", repo);
    const error = captureError();

    expect(await runCli(["repo", "remove", repo.id])).toBe(1);
    expect(error()).toContain(`Cannot remove repo ${repo.id}: referenced by workspace`);
    expect(error()).toContain('"WS-A"');
    expect(error()).toContain('"WS-B"');
    expect(readRegistry(home).repos.map((entry) => entry.id)).toEqual([repo.id]);
  });

  it("blocks removal when a workspace references the repo only by managed path", async () => {
    const { home, repo } = await registeredRepo();
    writeReferencingManifest(home, "TICKET-2", { ...repo, id: "different-id" });
    const error = captureError();

    expect(await runCli(["repo", "remove", repo.id])).toBe(1);
    expect(error()).toContain(`Cannot remove repo ${repo.id}: referenced by workspace`);
  });

  it("blocks removal when a workspace manifest is uninspectable", async () => {
    const { home, repo } = await registeredRepo();
    writeFileSync(path.join(home, "workspaces", "CORRUPT.json"), "this is not valid json {{{");
    const error = captureError();

    expect(await runCli(["repo", "remove", repo.id])).toBe(1);
    expect(error()).toContain(
      `Cannot remove repo ${repo.id}: workspace manifest(s) for "CORRUPT" could not be inspected`
    );
  });
});

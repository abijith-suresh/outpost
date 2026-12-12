import { describe, expect, it, vi } from "vitest";

import {
  createManagedRepoFixture,
  createTempDir,
  GIT_STDERR_SENTINEL,
  GIT_STDOUT_SENTINEL,
  installNoisyGitShim,
  makeRepoRecord,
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

/** One fetchable mirror plus `extra` registry records written directly to repos.json. */
async function registryFixture(extra: (home: string) => ReturnType<typeof makeRepoRecord>[]) {
  const home = createTempDir("outpost-test-");
  process.env.OUTPOST_HOME = home;
  await runCli(["init"]);
  const source = await createManagedRepoFixture();
  await runCli(["repo", "add", source.tempRepo]);
  const registryPath = path.join(home, "repos.json");
  const registry = JSON.parse(readFileSync(registryPath, "utf8"));
  registry.repos[0].lastFetchedAt = "2026-02-01T00:00:00.000Z";
  registry.repos.push(...extra(home));
  writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`);
  return home;
}

function brokenRecord(home: string) {
  const managedRepoPath = path.join(home, "repos", "broken.git");
  mkdirSync(managedRepoPath, { recursive: true });
  return makeRepoRecord({ id: "broken", managedRepoPath, sourceRepoPath: "/tmp/broken" });
}

describe("repo fetch --all", () => {
  it("succeeds against an empty registry", async () => {
    process.env.OUTPOST_HOME = createTempDir("outpost-test-");
    await runCli(["init"]);
    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(await runCli(["repo", "fetch", "--all"])).toBe(0);
    expect(infoSpy.mock.calls.map((call) => call[0])).toEqual([
      "outpost repo fetch",
      "repos: 0",
      "fetched: 0",
      "failed: 0",
    ]);
  });

  it("continues across failures, reports both results in human and json output, and exits 1", async () => {
    const home = await registryFixture((home) => [brokenRecord(home)]);
    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(await runCli(["repo", "fetch", "--all"])).toBe(1);
    const lines = infoSpy.mock.calls.map((call) => String(call[0]));
    expect(lines.slice(1, 4)).toEqual(["repos: 2", "fetched: 1", "failed: 1"]);
    expect(lines).toContain("- broken (id: broken) [failed]");
    expect(lines.some((line) => line.startsWith("  error: "))).toBe(true);
    expect(lines.some((line) => line.includes("[fetched]"))).toBe(true);
    const { repos } = readRegistry(home);
    expect(repos.map((repo) => repo.id)).toEqual([expect.any(String), "broken"]);
    expect(repos[0]).toMatchObject({ lastFetchedAt: expect.any(String) });
    expect(repos[0].lastFetchedAt).not.toBe("2026-02-01T00:00:00.000Z");
    expect(repos[1].lastFetchedAt).toBe("2026-01-01T00:00:00.000Z");

    infoSpy.mockClear();
    expect(await runCli(["repo", "fetch", "--all", "--json"])).toBe(1);
    expect(infoSpy).toHaveBeenCalledTimes(1);
    const output = JSON.parse(String(infoSpy.mock.calls[0]?.[0]));
    expect(output).toMatchObject({
      ok: false,
      exitCode: 1,
      command: "repo fetch",
      data: { repoCount: 2, fetchedCount: 1, failedCount: 1 },
    });
    expect(
      output.data.results.map((result: { fetchStatus: string }) => result.fetchStatus)
    ).toEqual(expect.arrayContaining(["fetched", "failed"]));
    expect(
      output.data.results.find((result: { id: string }) => result.id === "broken").error
    ).toEqual(expect.any(String));
  });

  it("keeps captured git fetch diagnostics structured in json and out of human output", async () => {
    const home = await registryFixture(() => []);
    const managedRepoPath = readRegistry(home).repos[0].managedRepoPath;
    installNoisyGitShim("fetch");
    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await runCli(["repo", "fetch", "--all", "--json"])).toBe(1);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledTimes(1);
    const result = JSON.parse(String(infoSpy.mock.calls[0]?.[0])).data.results[0];
    expect(result.error).toBe(`git fetch failed for ${managedRepoPath} (exit status 23)`);
    expect(result.diagnostics).toHaveLength(80);
    expect(result.diagnostics).toContainEqual({
      stream: "stdout",
      line: noisyGitLine(GIT_STDOUT_SENTINEL, 0),
    });
    expect(result.diagnostics).toContainEqual({
      stream: "stderr",
      line: noisyGitLine(GIT_STDERR_SENTINEL, 0),
    });

    infoSpy.mockClear();
    expect(await runCli(["repo", "fetch", "--all"])).toBe(1);
    const humanOutput = infoSpy.mock.calls.map(([line]) => String(line)).join("\n");
    expect(humanOutput).toContain(
      `error: git fetch failed for ${managedRepoPath} (exit status 23)`
    );
    expect(humanOutput).not.toContain(GIT_STDOUT_SENTINEL);
    expect(humanOutput).not.toContain(GIT_STDERR_SENTINEL);
    expect(errorSpy).not.toHaveBeenCalled();
  }, 10_000);
});

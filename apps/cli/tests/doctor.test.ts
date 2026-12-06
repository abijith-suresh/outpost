import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { CURRENT_CONFIG_VERSION, migrateConfig } from "../src/config.js";
import {
  createTempDir,
  mkdirSync,
  path,
  readRegistry,
  runCli,
  setupAfterEach,
  writeFileSync,
  writeRegistry,
} from "./helpers.ts";

setupAfterEach();

describe("run", () => {
  it("prints doctor output", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const exitCode = await runCli(["doctor"]);

    expect(exitCode).toBe(1);
    expect(infoSpy).toHaveBeenNthCalledWith(1, "outpost doctor");
    expect(infoSpy).toHaveBeenNthCalledWith(2, "status: not-initialized");
    expect(infoSpy).toHaveBeenNthCalledWith(3, `resolved outpost home: ${tempHome}`);
    expect(infoSpy).toHaveBeenNthCalledWith(4, "initialized: false");
    expect(infoSpy).toHaveBeenNthCalledWith(5, "missing repos: 0");
  });

  it("prints doctor output as json", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const exitCode = await runCli(["doctor", "--json"]);

    expect(exitCode).toBe(1);
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(infoSpy.mock.calls[0]?.[0]).toContain('"ok": false');
    expect(infoSpy.mock.calls[0]?.[0]).toContain('"exitCode": 1');
    expect(infoSpy.mock.calls[0]?.[0]).toContain('"command": "doctor"');
    expect(infoSpy.mock.calls[0]?.[0]).toContain('"status": "not-initialized"');
    expect(infoSpy.mock.calls[0]?.[0]).toContain('"initialized": false');
    expect(infoSpy.mock.calls[0]?.[0]).toContain('"missingRepoCount": 0');
    expect(infoSpy.mock.calls[0]?.[0]).toContain('"missingRepos": []');
    expect(infoSpy.mock.calls[0]?.[0]).toContain(`"outpostHome": "${tempHome}"`);
  });

  it("prints initialized doctor output", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;

    await runCli(["init"]);

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const exitCode = await runCli(["doctor"]);

    expect(exitCode).toBe(0);
    expect(infoSpy).toHaveBeenNthCalledWith(1, "outpost doctor");
    expect(infoSpy).toHaveBeenNthCalledWith(2, "status: ok");
    expect(infoSpy).toHaveBeenNthCalledWith(3, `resolved outpost home: ${tempHome}`);
    expect(infoSpy).toHaveBeenNthCalledWith(4, "initialized: true");
    expect(infoSpy).toHaveBeenNthCalledWith(5, "missing repos: 0");
    expect(infoSpy).toHaveBeenNthCalledWith(
      6,
      `config file path: ${path.join(tempHome, "config.json")}`
    );
    expect(infoSpy).toHaveBeenNthCalledWith(
      7,
      `repo registry file path: ${path.join(tempHome, "repos.json")}`
    );
    expect(infoSpy).toHaveBeenNthCalledWith(8, `repos root: ${path.join(tempHome, "repos")}`);
    expect(infoSpy).toHaveBeenNthCalledWith(
      9,
      `worktrees root: ${path.join(tempHome, "worktrees")}`
    );
    expect(infoSpy).toHaveBeenNthCalledWith(10, "repo count: 0");
  });

  it("prints initialized doctor output as json", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;

    await runCli(["init"]);

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const exitCode = await runCli(["doctor", "--json"]);
    const output = JSON.parse(String(infoSpy.mock.calls[0]?.[0])) as {
      ok: boolean;
      command: string;
      exitCode: number;
      data: {
        diagnostics: Array<string>;
        initialized: boolean;
        missingRepoCount: number;
        repoCount: number;
        status: string;
      };
    };

    expect(exitCode).toBe(0);
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(output.ok).toBe(true);
    expect(output.exitCode).toBe(0);
    expect(output.command).toBe("doctor");
    expect(output.data.initialized).toBe(true);
    expect(output.data.status).toBe("ok");
    expect(output.data.missingRepoCount).toBe(0);
    expect(output.data.repoCount).toBe(0);
    expect(output.data.diagnostics).toEqual([]);
  });

  it("prints degraded doctor output when managed repos are missing", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;

    await runCli(["init"]);

    const existingManagedRepoPath = path.join(tempHome, "repos", "alpha.git");
    const missingManagedRepoPath = path.join(tempHome, "repos", "beta.git");
    mkdirSync(existingManagedRepoPath, { recursive: true });

    writeRegistry(tempHome, [
      {
        id: "alpha",
        importedAt: "2026-01-01T00:00:00.000Z",
        lastFetchedAt: "2026-01-01T00:00:00.000Z",
        managedRepoPath: existingManagedRepoPath,
        name: "alpha",
        remoteName: "origin",
        remoteUrl: "https://example.com/alpha.git",
        sourceRepoPath: "/tmp/alpha",
      },
      {
        id: "beta",
        importedAt: "2026-01-02T00:00:00.000Z",
        lastFetchedAt: "2026-01-02T00:00:00.000Z",
        managedRepoPath: missingManagedRepoPath,
        name: "beta",
        remoteName: "origin",
        remoteUrl: "https://example.com/beta.git",
        sourceRepoPath: "/tmp/beta",
      },
    ]);

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const exitCode = await runCli(["doctor"]);

    expect(exitCode).toBe(1);
    expect(infoSpy).toHaveBeenNthCalledWith(2, "status: degraded");
    expect(infoSpy).toHaveBeenNthCalledWith(5, "missing repos: 1");
    expect(infoSpy).toHaveBeenNthCalledWith(11, `missing managed repo: ${missingManagedRepoPath}`);
  });

  it("prints degraded doctor output as json when managed repos are missing", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;

    await runCli(["init"]);

    const missingManagedRepoPath = path.join(tempHome, "repos", "missing.git");

    writeRegistry(tempHome, [
      {
        id: "missing",
        importedAt: "2026-01-01T00:00:00.000Z",
        lastFetchedAt: "2026-01-01T00:00:00.000Z",
        managedRepoPath: missingManagedRepoPath,
        name: "missing",
        remoteName: "origin",
        remoteUrl: "https://example.com/missing.git",
        sourceRepoPath: "/tmp/missing",
      },
    ]);

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const exitCode = await runCli(["doctor", "--json"]);

    expect(exitCode).toBe(1);
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(infoSpy.mock.calls[0]?.[0]).toContain('"ok": false');
    expect(infoSpy.mock.calls[0]?.[0]).toContain('"exitCode": 1');
    expect(infoSpy.mock.calls[0]?.[0]).toContain('"command": "doctor"');
    expect(infoSpy.mock.calls[0]?.[0]).toContain('"status": "degraded"');
    expect(infoSpy.mock.calls[0]?.[0]).toContain('"missingRepoCount": 1');
    expect(infoSpy.mock.calls[0]?.[0]).toContain(
      `"missingRepos": [\n      "${missingManagedRepoPath}"`
    );
  });

  it("prints error doctor output when config JSON is invalid", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;

    await runCli(["init"]);

    const configPath = path.join(tempHome, "config.json");
    writeFileSync(configPath, "{invalid json\n");

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const exitCode = await runCli(["doctor"]);

    expect(exitCode).toBe(1);
    expect(infoSpy).toHaveBeenNthCalledWith(1, "outpost doctor");
    expect(infoSpy.mock.calls[1]?.[0]).toContain("status: error:");
    expect(infoSpy.mock.calls[1]?.[0]).toContain(`Invalid JSON in config file ${configPath}`);
  });

  it("prints error doctor output as json when config JSON is invalid", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;

    await runCli(["init"]);

    const configPath = path.join(tempHome, "config.json");
    writeFileSync(configPath, "{invalid json\n");

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const exitCode = await runCli(["doctor", "--json"]);
    const output = JSON.parse(String(infoSpy.mock.calls[0]?.[0])) as {
      ok: boolean;
      exitCode: number;
      data: {
        diagnostics: Array<string>;
        initialized: boolean;
        status: string;
      };
    };

    expect(exitCode).toBe(1);
    expect(output.ok).toBe(false);
    expect(output.exitCode).toBe(1);
    expect(output.data.initialized).toBe(true);
    expect(output.data.status).toContain("error:");
    expect(output.data.status).not.toBe("ok");
    expect(output.data.diagnostics).toHaveLength(1);
    expect(output.data.diagnostics[0]).toContain(`Invalid JSON in config file ${configPath}`);
  });

  it("prints error doctor output when repo registry JSON is invalid", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;

    await runCli(["init"]);

    const registryPath = path.join(tempHome, "repos.json");
    writeFileSync(registryPath, "{invalid json\n");

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const exitCode = await runCli(["doctor"]);

    expect(exitCode).toBe(1);
    expect(infoSpy.mock.calls[1]?.[0]).toContain("status: error:");
    expect(infoSpy.mock.calls[1]?.[0]).toContain(`Invalid JSON in repo registry ${registryPath}`);
  });

  it("prints error doctor output as json when repo registry shape is invalid", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;

    await runCli(["init"]);

    const registryPath = path.join(tempHome, "repos.json");
    writeFileSync(registryPath, `${JSON.stringify({ repos: [{ id: "alpha" }] }, null, 2)}\n`);

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const exitCode = await runCli(["doctor", "--json"]);
    const output = JSON.parse(String(infoSpy.mock.calls[0]?.[0])) as {
      ok: boolean;
      exitCode: number;
      data: {
        diagnostics: Array<string>;
        initialized: boolean;
        status: string;
      };
    };

    expect(exitCode).toBe(1);
    expect(output.ok).toBe(false);
    expect(output.exitCode).toBe(1);
    expect(output.data.initialized).toBe(true);
    expect(output.data.status).toContain("error:");
    expect(output.data.status).not.toBe("ok");
    expect(output.data.diagnostics).toHaveLength(1);
    expect(output.data.diagnostics[0]).toContain(`Invalid repo registry ${registryPath}`);
  });

  it("initializes outpost home and worktrees root", async () => {
    const tempHome = createTempDir("outpost-test-");
    process.env.OUTPOST_HOME = tempHome;

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const exitCode = await runCli(["init"]);

    expect(exitCode).toBe(0);
    expect(infoSpy).toHaveBeenNthCalledWith(1, "outpost init");
    expect(infoSpy).toHaveBeenNthCalledWith(2, `outpost home: ${tempHome}`);
    expect(infoSpy).toHaveBeenNthCalledWith(3, `repos root: ${path.join(tempHome, "repos")}`);
    expect(infoSpy).toHaveBeenNthCalledWith(
      4,
      `worktrees root: ${path.join(tempHome, "worktrees")}`
    );

    const registry = readRegistry(tempHome);

    expect(registry).toEqual({ repos: [] });
  });
});

describe("migrateConfig", () => {
  it("loads current version config", async () => {
    const raw = {
      version: CURRENT_CONFIG_VERSION,
      outpostHome: "/tmp/outpost",
      reposRoot: "/tmp/outpost/repos",
      worktreesRoot: "/tmp/outpost/worktrees",
    };

    const result = await Effect.runPromise(migrateConfig(raw));

    expect(result).toEqual(raw);
  });

  it("rejects future version config with clear error", async () => {
    const raw = {
      version: CURRENT_CONFIG_VERSION + 1,
      outpostHome: "/tmp/outpost",
      reposRoot: "/tmp/outpost/repos",
      worktreesRoot: "/tmp/outpost/worktrees",
    };

    await expect(Effect.runPromise(migrateConfig(raw))).rejects.toThrow(
      `Config version ${CURRENT_CONFIG_VERSION + 1} is newer than the supported version ${CURRENT_CONFIG_VERSION}. Please upgrade outpost.`
    );
  });

  it("treats missing version as legacy without upgrading state", async () => {
    const raw = {
      outpostHome: "/tmp/outpost",
      reposRoot: "/tmp/outpost/repos",
      worktreesRoot: "/tmp/outpost/worktrees",
    };

    const result = await Effect.runPromise(migrateConfig(raw));

    expect(result).toEqual({
      ...raw,
      version: 1,
    });
  });

  it("passes through non-object values unchanged", async () => {
    const result = await Effect.runPromise(migrateConfig("not an object"));

    expect(result).toBe("not an object");
  });
});

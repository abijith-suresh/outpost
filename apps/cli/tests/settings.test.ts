import { describe, expect, it } from "vitest";
import {
  createRemote,
  createTempDir,
  fail,
  ok,
  path,
  readFileSync,
  readJson,
  start,
  useHome,
  writeFileSync,
} from "./helpers.ts";

describe("settings and guidance", () => {
  it("applies extra instructions to future workspaces only", async () => {
    const home = useHome();
    await ok("repo", "add", createRemote("svc").url);
    await ok("create", "T-1", "--repo", "svc");
    const file = path.join(createTempDir(), "extra.md");
    writeFileSync(file, "Always run the tests.\n");
    expect(await ok("guidance", "set", file)).toEqual({
      bytes: 22,
    });
    expect((await ok("config", "list")).guidance).toBe("Always run the tests.\n");
    const preview = await ok("guidance", "preview", "T-2", "--repo", "svc", "--type", "fix");
    expect(preview).toMatchObject({ ticket: "T-2", branch: "fix/T-2" });
    expect(preview.content).toContain("Always run the tests.");
    await ok("create", "T-2", "--repo", "svc");
    expect(readFileSync(path.join(home, "worktrees", "T-2", "AGENTS.md"), "utf8")).toContain(
      "Always run the tests."
    );
    expect(readFileSync(path.join(home, "worktrees", "T-1", "AGENTS.md"), "utf8")).not.toContain(
      "Always run"
    );
    expect((await ok("guidance", "clear")).bytes).toBe(0);
    expect(readJson(path.join(home, "config.json"))).toMatchObject({
      version: 5,
      guidance: "",
    });
    writeFileSync(file, "x".repeat(65537));
    expect(await fail("guidance", "set", file)).toMatchObject({ reason: "invalid-arguments" });
  });

  it("shows configuration without creating state", async () => {
    const home = useHome();
    expect(await ok("config", "list")).toEqual({
      version: 5,
      worktreesRoot: path.join(home, "worktrees"),
      trustedWorktreesRoots: [path.join(home, "worktrees")],
      guidance: "",
      home,
      initialized: false,
      configFile: path.join(home, "config.json"),
      registryFile: path.join(home, "repos.json"),
    });
    expect(await fail("config", "set", "reposRoot", "/x")).toMatchObject({
      reason: "invalid-arguments",
      message: "Unknown setting reposRoot.",
      action: "The only setting is worktrees-root.",
    });
    expect(await ok("config", "get", "worktrees-root")).toEqual({
      key: "worktrees-root",
      value: path.join(home, "worktrees"),
    });
    const text = await start(["config", "get", "worktrees-root"]).result;
    expect(text.stdout).toBe(`${path.join(home, "worktrees")}\n`);
  });
});

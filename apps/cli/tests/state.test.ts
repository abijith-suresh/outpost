import { readdirSync, renameSync, symlinkSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Manifest } from "../src/domain/workspace-manifest.ts";
import {
  cli,
  createRemote,
  existsSync,
  fail,
  git,
  mkdirSync,
  ok,
  partial,
  path,
  preserved,
  readJson,
  snapshot,
  storeOf,
  useHome,
  writeFileSync,
} from "./helpers.ts";

describe("persisted state", () => {
  it("creates versioned state only on the first change", async () => {
    const home = useHome();
    expect(await ok("list")).toEqual({ workspaces: [] });
    expect((await ok("config", "list")).initialized).toBe(false);
    expect(readdirSync(home)).toEqual([".daemon"]);
    await ok("repo", "add", createRemote("svc").url);
    expect(readJson(path.join(home, "repos.json")).version).toBe(6);
    expect(existsSync(path.join(home, "config.json"))).toBe(false);
  });

  it.each([
    [
      "config.json",
      { version: 4, worktreesRoot: "/x/w", trustedWorktreesRoots: ["/x/w"], extraInstructions: "" },
    ],
    ["repos.json", { version: 5, repositories: [] }],
    ["repos.json", { repos: [] }],
  ])("refuses an earlier release's %s without touching the home", async (file, contents) => {
    const home = useHome();
    mkdirSync(path.join(home, "workspaces"), { recursive: true });
    writeFileSync(path.join(home, file), JSON.stringify(contents));
    const before = snapshot(home);
    const remote = createRemote("svc");
    for (const args of [
      ["repo", "add", remote.url],
      ["repo", "list"],
      ["create", "T-1", "--repo", "svc"],
      ["list"],
      ["remove", "T-1"],
      ["config", "set", "worktrees-root", path.join(home, "elsewhere")],
    ])
      expect(await fail(...args), args.join(" ")).toMatchObject({ reason: "unsupported-state" });
    expect((await partial("doctor")).status).toBe("unsupported");
    preserved(before);
    expect(
      Object.keys(snapshot(home)).filter((file) => !file.startsWith(path.join(home, ".daemon")))
    ).toEqual(Object.keys(before));
  });

  it("reports and preserves unsupported workspace records", async () => {
    const home = useHome();
    const remote = createRemote("svc");
    await ok("repo", "add", remote.url);
    mkdirSync(path.join(home, "workspaces"), { recursive: true });
    for (const [ticket, version] of [
      ["OLD", 7],
      ["NEW", 10],
      ["BARE", undefined],
    ] as const)
      writeFileSync(
        path.join(home, "workspaces", `${ticket}.json`),
        JSON.stringify({ version, ticket })
      );
    const before = snapshot(path.join(home, "workspaces"));
    const listed = await ok("list");
    expect(
      listed.workspaces.map((w: { state: string; reason: string }) => [w.state, w.reason])
    ).toEqual([
      ["invalid", "unsupported-state"],
      ["invalid", "unsupported-state"],
      ["invalid", "unsupported-state"],
    ]);
    expect(await fail("status", "OLD")).toMatchObject({ reason: "unsupported-state" });
    expect(await fail("remove", "OLD", "--force")).toMatchObject({ reason: "unsupported-state" });
    expect(await fail("create", "OLD", "--repo", "svc")).toMatchObject({
      reason: "workspace-exists",
    });
    expect(await fail("repo", "remove", "svc")).toMatchObject({ reason: "repo-in-use" });
    expect((await partial("doctor")).workspaces).toHaveLength(3);
    preserved(before);
  });

  it("serializes mutations with one home lock and leaves reads available", async () => {
    const home = useHome();
    await ok("repo", "add", createRemote("svc").url);
    writeFileSync(path.join(home, ".mutation.lock"), "{}\n");
    expect(await fail("create", "T-1", "--repo", "svc")).toMatchObject({
      reason: "lock-held",
      retryable: true,
    });
    expect(await fail("repo", "set", "svc", "--add-tag", "x")).toMatchObject({
      reason: "lock-held",
    });
    expect(await ok("list")).toEqual({ workspaces: [] });
    expect((await ok("doctor")).lock).toMatchObject({ path: path.join(home, ".mutation.lock") });
    expect(existsSync(path.join(home, ".mutation.lock"))).toBe(true);
  });

  it("reports lock-held without owner details when the lock file is empty", async () => {
    const home = useHome();
    await ok("repo", "add", createRemote("svc").url);
    const lockPath = path.join(home, ".mutation.lock");
    writeFileSync(lockPath, "");
    const error = await fail("create", "T-1", "--repo", "svc");
    expect(error).toMatchObject({
      reason: "lock-held",
      retryable: true,
      message: "Another Outpost operation is running.",
    });
    expect(error.action).toContain(lockPath);
    expect(existsSync(lockPath)).toBe(true);
  });

  it("never adopts or deletes artifacts of an unconfirmed member after a crash", async () => {
    const home = useHome();
    const remote = createRemote("svc");
    await ok("repo", "add", remote.url);
    await ok("create", "T-1", "--repo", "svc");
    // Simulate a crash between `git worktree add` and recording it as active.
    const file = path.join(home, "workspaces", "T-1.json");
    const manifest = readJson(file);
    writeFileSync(
      file,
      JSON.stringify({ ...manifest, members: [{ ...manifest.members[0], state: "pending" }] })
    );
    const status = await partial("status", "T-1");
    expect(status.members[0].blockers).toEqual([expect.objectContaining({ code: "unconfirmed" })]);
    const blocked = await partial("remove", "T-1", "--force");
    expect(blocked.blockers).toEqual([expect.objectContaining({ code: "unconfirmed" })]);
    const worktree = path.join(home, "worktrees", "T-1", "svc");
    expect(existsSync(worktree)).toBe(true);
    // After the user removes it with Git, Outpost drops the record.
    git(storeOf(home, "svc"), "worktree", "remove", worktree);
    git(storeOf(home, "svc"), "branch", "-D", "feat/T-1");
    expect(await ok("remove", "T-1")).toMatchObject({ status: "removed", manifest: "deleted" });
    expect((await cli("list")).envelope.data.workspaces).toEqual([]);
  });

  it("keeps earlier workspace roots trusted after changing the root for future workspaces", async () => {
    const home = useHome();
    await ok("repo", "add", createRemote("svc").url);
    await ok("create", "T-1", "--repo", "svc");
    const next = path.join(home, "next-root");
    const set = await ok("config", "set", "worktrees-root", next);
    expect(set.trustedWorktreesRoots).toEqual([path.join(home, "worktrees"), next]);
    expect((await ok("create", "T-2", "--repo", "svc")).path).toBe(path.join(next, "T-2"));
    expect((await ok("status", "T-1")).path).toBe(path.join(home, "worktrees", "T-1"));
    const inside = path.join(next, "T-1", "svc", "inner");
    expect((await fail("config", "set", "worktrees-root", inside)).reason).toBe(
      "invalid-arguments"
    );
    expect(await fail("config", "set", "worktrees-root", "relative")).toMatchObject({
      reason: "invalid-arguments",
    });
    await ok("remove", "T-1");
    await ok("remove", "T-2");
  });

  it.each([
    ["a blank base", (m: Manifest) => ({ ...m, members: [{ ...m.members[0], base: "   " }] })],
    [
      "a path-like member id",
      (m: Manifest) => ({ ...m, members: [{ ...m.members[0], id: "../x" }] }),
    ],
    ["a branch that is not a ref name", (m: Manifest) => ({ ...m, branch: "feat/../x" })],
    ["a relative root", (m: Manifest) => ({ ...m, root: "worktrees" })],
  ])("refuses a record with %s and leaves everything untouched", async (_label, corrupt) => {
    const home = useHome();
    await ok("repo", "add", createRemote("svc").url);
    await ok("create", "T-1", "--repo", "svc");
    const file = path.join(home, "workspaces", "T-1.json");
    writeFileSync(file, JSON.stringify(corrupt(readJson(file))));
    const before = snapshot(path.join(home, "workspaces"));
    expect(await fail("status", "T-1")).toMatchObject({ reason: "invalid-state" });
    expect(await fail("remove", "T-1", "--force")).toMatchObject({ reason: "invalid-state" });
    expect(existsSync(path.join(home, "worktrees", "T-1", "svc", "README.md"))).toBe(true);
    preserved(before);
  });

  it("refuses a ticket folder replaced by a link to another location", async () => {
    const home = useHome();
    await ok("repo", "add", createRemote("svc").url);
    await ok("create", "T-1", "--repo", "svc");
    const folder = path.join(home, "worktrees", "T-1");
    const moved = path.join(home, "elsewhere");
    renameSync(folder, moved);
    symlinkSync(moved, folder, "junction");
    expect(await fail("status", "T-1")).toMatchObject({ reason: "invalid-state" });
    expect(await fail("remove", "T-1", "--force")).toMatchObject({ reason: "invalid-state" });
    expect(existsSync(path.join(moved, "svc", "README.md"))).toBe(true);
    expect(existsSync(path.join(moved, "AGENTS.md"))).toBe(true);
  });
});

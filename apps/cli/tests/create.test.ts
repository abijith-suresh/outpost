import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { describe, expect, it, vi } from "vitest";
import { createWorkspace } from "../src/application/workspace-create.ts";
import { outpostError } from "../src/outpost-error.ts";
import * as Agents from "../src/workspace-agents.ts";
import * as Manifest from "../src/workspace-manifest.ts";
import {
  createRemote,
  existsSync,
  fail,
  git,
  mkdirSync,
  ok,
  path,
  preserved,
  type Remote,
  readFileSync,
  readJson,
  setupAfterEach,
  snapshot,
  storeOf,
  useHome,
} from "./helpers.ts";

setupAfterEach();

async function registered(...names: string[]) {
  const home = useHome();
  const remotes: Record<string, Remote> = {};
  for (const name of names) {
    remotes[name] = createRemote(name);
    await ok("repo", "add", remotes[name].url);
  }
  return { home, remotes };
}

const branches = (store: string) =>
  git(store, "for-each-ref", "--format=%(refname)", "refs/heads").split("\n").filter(Boolean);

describe("create", () => {
  it("creates the ticket folder with one fresh branch per repository from the latest base", async () => {
    const { home, remotes } = await registered("pricing-service", "user-service");
    const created = await ok(
      "create",
      "TCK-1234",
      "--repo",
      "pricing-service",
      "--repo",
      "user-service"
    );
    const folder = path.join(home, "worktrees", "TCK-1234");
    expect(created).toMatchObject({ ticket: "TCK-1234", path: folder, branch: "feat/TCK-1234" });
    for (const member of created.members) {
      const remote = remotes[member.id] as Remote;
      expect(member).toMatchObject({
        path: path.join(folder, member.id),
        base: "main",
        fetched: true,
      });
      expect(member.baseCommit).toBe(git(remote.bare, "rev-parse", "main"));
      expect(git(member.path, "branch", "--show-current")).toBe("feat/TCK-1234");
      expect(git(member.path, "rev-parse", "HEAD")).toBe(member.baseCommit);
      // New branches never track the base and nothing is pushed.
      expect(() => git(member.path, "rev-parse", "--abbrev-ref", "@{upstream}")).toThrow();
      expect(git(remote.bare, "branch", "--list", "feat/*")).toBe("");
      // The lazily created store fetched only the base branch.
      const store = storeOf(home, member.id);
      expect(git(store, "for-each-ref", "--format=%(refname)", "refs/remotes")).toBe(
        "refs/remotes/origin/HEAD\nrefs/remotes/origin/main"
      );
      expect(() => git(store, "config", "--get-all", "remote.origin.fetch")).toThrow();
    }
    expect(readFileSync(path.join(folder, "AGENTS.md"), "utf8")).toContain("feat/TCK-1234");
    expect(readJson(path.join(home, "workspaces", "TCK-1234.json"))).toMatchObject({
      version: 9,
      branch: "feat/TCK-1234",
      members: [
        { id: "pricing-service", state: "active" },
        { id: "user-service", state: "active" },
      ],
    });
  });

  it("fetches the latest base on every online create, reusing each store", async () => {
    const { home, remotes } = await registered("svc");
    await ok("create", "A-1", "--repo", "svc");
    const storeId = git(storeOf(home, "svc"), "rev-parse", "--git-dir");
    const newer = remotes.svc?.push("change.txt", "new\n") as string;
    const second = await ok("create", "A-2", "--repo", "svc", "--type", "fix");
    expect(second.branch).toBe("fix/A-2");
    expect(second.members[0].baseCommit).toBe(newer);
    expect(git(storeOf(home, "svc"), "rev-parse", "--git-dir")).toBe(storeId);
  });

  it("follows the remote HEAD by default and honors repository and explicit bases", async () => {
    const home = useHome();
    const remote = createRemote("app", { branches: ["develop", "release"], head: "develop" });
    await ok("repo", "add", remote.url);
    const followed = await ok("create", "B-1", "--repo", "app");
    expect(followed.members[0]).toMatchObject({
      base: "develop",
      baseCommit: git(remote.bare, "rev-parse", "develop"),
    });
    await ok("repo", "set", "app", "--base", "release");
    expect((await ok("create", "B-2", "--repo", "app")).members[0].base).toBe("release");
    const explicit = await ok(
      "create",
      "B-3",
      "--repo",
      "app",
      "--base",
      "main",
      "--branch",
      "spike/custom"
    );
    expect(explicit).toMatchObject({ branch: "spike/custom", members: [{ base: "main" }] });
    expect(git(path.join(home, "worktrees", "B-3", "app"), "branch", "--show-current")).toBe(
      "spike/custom"
    );
  });

  it("fails without falling back when the remote cannot be fetched, then works offline from the cache", async () => {
    const { home, remotes } = await registered("svc");
    await ok("create", "C-1", "--repo", "svc");
    const cached = git(remotes.svc?.bare as string, "rev-parse", "main");
    remotes.svc?.push("later.txt", "later\n");
    rmSync(remotes.svc?.bare as string, { recursive: true, force: true });
    expect(await fail("create", "C-2", "--repo", "svc")).toMatchObject({ reason: "fetch-failed" });
    expect(existsSync(path.join(home, "worktrees", "C-2"))).toBe(false);
    expect(existsSync(path.join(home, "workspaces", "C-2.json"))).toBe(false);
    const offline = await ok("create", "C-2", "--repo", "svc", "--offline");
    expect(offline).toMatchObject({
      offline: true,
      members: [{ base: "main", baseCommit: cached, fetched: false }],
    });
    expect(
      await fail("create", "C-3", "--repo", "svc", "--offline", "--base", "develop")
    ).toMatchObject({
      reason: "base-missing",
    });
  });

  it("fails offline when nothing was cached yet and reports a missing remote base", async () => {
    const { home } = await registered("svc");
    expect(await fail("create", "D-1", "--repo", "svc", "--offline")).toMatchObject({
      reason: "base-missing",
    });
    expect(existsSync(storeOf(home, "svc"))).toBe(false);
    expect(await fail("create", "D-1", "--repo", "svc", "--base", "nope")).toMatchObject({
      reason: "base-missing",
    });
    expect(existsSync(path.join(home, "worktrees", "D-1"))).toBe(false);
  });

  it("previews without network access or writes", async () => {
    const { home, remotes } = await registered("svc");
    await ok("create", "E-1", "--repo", "svc");
    const before = snapshot(home);
    const remoteBefore = snapshot(remotes.svc?.bare as string);
    const preview = await ok("create", "E-2", "--repo", "svc", "--dry-run");
    expect(preview).toMatchObject({
      dryRun: true,
      members: [{ base: "remote HEAD", baseCommit: null }],
    });
    const offline = await ok(
      "create",
      "E-2",
      "--repo",
      "svc",
      "--dry-run",
      "--offline",
      "--base",
      "main"
    );
    expect(offline.members[0].baseCommit).toBe(
      git(remotes.svc?.bare as string, "rev-parse", "main")
    );
    // Without --base, the offline preview uses the cached remote HEAD, like offline create.
    const followed = await ok("create", "E-3", "--repo", "svc", "--dry-run", "--offline");
    expect(followed.members[0]).toMatchObject({
      base: "main",
      baseCommit: offline.members[0].baseCommit,
    });
    preserved(before);
    preserved(remoteBefore);
    expect(existsSync(path.join(home, "worktrees", "E-2"))).toBe(false);
    const created = await ok("create", "E-3", "--repo", "svc", "--offline");
    expect(created.members[0]).toMatchObject(followed.members[0]);
  });

  it("selects repositories by tag", async () => {
    useHome();
    for (const [name, tag] of [
      ["a", "web"],
      ["b", "web"],
      ["c", "jobs"],
    ] as const) {
      const remote = createRemote(name);
      await ok("repo", "add", remote.url, "--tag", tag);
    }
    const created = await ok("create", "F-1", "--tag", "web");
    expect(created.members.map((member: { id: string }) => member.id)).toEqual(["a", "b"]);
    expect(await fail("create", "F-2", "--tag", "none")).toMatchObject({
      reason: "invalid-arguments",
    });
    expect(await fail("create", "F-2", "--repo", "zzz")).toMatchObject({ reason: "repo-missing" });
  });

  it("points existing tickets to status and never adopts folders or branches", async () => {
    const { home } = await registered("svc");
    await ok("create", "G-1", "--repo", "svc");
    expect(await fail("create", "G-1", "--repo", "svc")).toMatchObject({
      reason: "workspace-exists",
    });
    expect(await fail("create", "g-1", "--repo", "svc")).toMatchObject({
      reason: "workspace-exists",
    });
    mkdirSync(path.join(home, "worktrees", "G-2"), { recursive: true });
    expect(await fail("create", "G-2", "--repo", "svc")).toMatchObject({
      reason: "workspace-exists",
    });
    const store = storeOf(home, "svc");
    git(store, "branch", "feat/G-3", "refs/remotes/origin/main");
    const before = git(store, "rev-parse", "feat/G-3");
    expect(await fail("create", "G-3", "--repo", "svc")).toMatchObject({ reason: "branch-exists" });
    expect(git(store, "rev-parse", "feat/G-3")).toBe(before);
    expect(existsSync(path.join(home, "worktrees", "G-3"))).toBe(false);
    expect(
      await fail("create", "G-4", "--repo", "svc", "--type", "fix", "--branch", "x")
    ).toMatchObject({
      reason: "invalid-arguments",
    });
    expect(await fail("create", "../G", "--repo", "svc")).toMatchObject({
      reason: "invalid-arguments",
    });
  });

  it("refuses a repository id that would collide with the generated AGENTS.md", async () => {
    const home = useHome();
    const remote = createRemote("svc");
    await ok("repo", "add", remote.url, "--id", "agents.md");
    expect(await fail("create", "I-1", "--repo", "agents.md")).toMatchObject({
      reason: "invalid-state",
      message: expect.stringContaining("collides with reserved generated path AGENTS.md"),
    });
    expect(existsSync(path.join(home, "worktrees", "I-1"))).toBe(false);
    expect(existsSync(path.join(home, "workspaces", "I-1.json"))).toBe(false);
  });

  it("never borrows store identity from parent config or accepts a valueless duplicate", async () => {
    const { home, remotes } = await registered("svc");
    const store = storeOf(home, "svc");
    git(home, "init", "--quiet");
    git(home, "config", "core.bare", "true");
    git(home, "config", "outpost.repository", "svc");
    git(home, "config", "remote.origin.url", remotes.svc.url);
    mkdirSync(store, { recursive: true });
    expect(await fail("create", "PARENT", "--repo", "svc", "--dry-run")).toMatchObject({
      reason: "invalid-state",
    });
    rmSync(store, { recursive: true });
    await ok("create", "SEED", "--repo", "svc");
    appendFileSync(path.join(store, "config"), "[outpost]\n  repository\n");
    expect(await fail("create", "DUP", "--repo", "svc")).toMatchObject({ reason: "invalid-state" });
    expect(existsSync(path.join(home, "worktrees", "DUP"))).toBe(false);
  });

  it("never fills in a missing local store marker from global Git config", async () => {
    const { home } = await registered("svc");
    await ok("create", "SEED", "--repo", "svc");
    const store = storeOf(home, "svc");
    git(store, "config", "--local", "--unset", "outpost.repository");
    process.env.GIT_CONFIG_GLOBAL = path.join(home, "global");
    writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[outpost]\n  repository = svc\n");
    const before = snapshot(store);
    expect(await fail("create", "GLOBAL", "--repo", "svc")).toMatchObject({
      reason: "invalid-state",
    });
    preserved(before);
  });

  it("keeps Git operations in the verified store when the caller exports GIT_DIR", async () => {
    const { home, remotes } = await registered("svc");
    await ok("create", "SEED", "--repo", "svc");
    process.env.GIT_DIR = path.join(remotes.svc.work, ".git");
    await ok("create", "LOCAL", "--repo", "svc", "--base", "main", "--offline");
    delete process.env.GIT_DIR;
    expect(branches(storeOf(home, "svc"))).toContain("refs/heads/feat/LOCAL");
    expect(branches(remotes.svc.work)).not.toContain("refs/heads/feat/LOCAL");
  });

  it("preserves ignored work and someone else's guidance when creation must roll back", async () => {
    const { home } = await registered("a", "b");
    await ok("create", "seed", "--repo", "a", "--repo", "b");
    const store = storeOf(home, "b");
    writeFileSync(path.join(storeOf(home, "a"), "info", "exclude"), ".env\n");
    git(store, "config", "core.hooksPath", path.join(store, "hooks"));
    writeFileSync(
      path.join(store, "hooks", "post-checkout"),
      `#!/bin/sh
echo draft > ../a/.env
cp ../../seed/AGENTS.md ../AGENTS.md
`,
      { mode: 0o755 }
    );
    const ticket = path.join(home, "worktrees", "late");
    await fail("create", "late", "--repo", "a", "--repo", "b");
    expect(readFileSync(path.join(ticket, "a", ".env"), "utf8")).toBe("draft\n");
    expect(readFileSync(path.join(ticket, "AGENTS.md"), "utf8")).toContain("feat/seed");
    expect(existsSync(path.join(ticket, "b"))).toBe(false);
    expect(readJson(path.join(home, "workspaces", "late.json")).members).toEqual([
      expect.objectContaining({ id: "a", state: "active" }),
    ]);
    expect(branches(storeOf(home, "a"))).toContain("refs/heads/feat/late");
    expect(branches(store)).not.toContain("refs/heads/feat/late");
  });

  it("rolls back every member when a late step fails", async () => {
    const { home } = await registered("a", "b");
    vi.spyOn(Agents, "writeAgents").mockImplementation(() =>
      Effect.fail(outpostError("operation-failed", "injected AGENTS.md failure"))
    );
    expect(await fail("create", "H-1", "--repo", "a", "--repo", "b")).toMatchObject({
      reason: "operation-failed",
      message: "injected AGENTS.md failure",
    });
    for (const id of ["a", "b"]) {
      expect(branches(storeOf(home, id))).toEqual([]);
      expect(git(storeOf(home, id), "worktree", "list", "--porcelain")).not.toContain("H-1");
    }
    expect(existsSync(path.join(home, "worktrees", "H-1"))).toBe(false);
    expect(existsSync(path.join(home, "workspaces", "H-1.json"))).toBe(false);
  });

  it("rolls back confirmed members when interrupted and keeps nothing it did not create", async () => {
    const { home } = await registered("a", "b");
    const original = Manifest.writeManifest;
    let reached = () => {};
    const gate = new Promise<void>((resolve) => {
      reached = resolve;
    });
    vi.spyOn(Manifest, "writeManifest").mockImplementation((target, manifest) =>
      manifest.members.some((member) => member.state === "active")
        ? original(target, manifest).pipe(
            Effect.andThen(Effect.sync(reached)),
            Effect.andThen(Effect.never)
          )
        : original(target, manifest)
    );
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const fiber = Effect.runFork(
      createWorkspace({
        ticket: "I-1",
        repos: ["a", "b"],
        tags: [],
        offline: false,
        dryRun: false,
      }).pipe(Effect.provide(NodeServices.layer))
    );
    await gate;
    expect(existsSync(path.join(home, "worktrees", "I-1", "a"))).toBe(true);
    await Effect.runPromise(Fiber.interrupt(fiber));
    vi.restoreAllMocks();
    for (const id of ["a", "b"]) expect(branches(storeOf(home, id))).toEqual([]);
    expect(existsSync(path.join(home, "worktrees", "I-1"))).toBe(false);
    expect(existsSync(path.join(home, "workspaces", "I-1.json"))).toBe(false);
    expect(existsSync(path.join(home, ".mutation.lock"))).toBe(false);
  });
});

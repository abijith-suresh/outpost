import { symlinkSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createRemote,
  createTempDir,
  existsSync,
  fail,
  git,
  ok,
  path,
  preserved,
  readJson,
  setupAfterEach,
  snapshot,
  storeOf,
  useHome,
} from "./helpers.ts";

setupAfterEach();

describe("repository registration", () => {
  it("records a remote URL without cloning, fetching or creating a store", async () => {
    const home = useHome();
    const remote = createRemote("pricing-service");
    const remoteBefore = snapshot(remote.bare);
    const added = await ok("repo", "add", remote.url, "--tag", "backend", "--base", "main");
    expect(added).toMatchObject({
      action: "registered",
      source: { kind: "url" },
      repository: {
        id: "pricing-service",
        remoteUrl: remote.url,
        baseBranch: "main",
        tags: ["backend"],
        store: { path: storeOf(home, "pricing-service"), initialized: false },
      },
    });
    expect(existsSync(storeOf(home, "pricing-service"))).toBe(false);
    preserved(remoteBefore);
    expect(readJson(path.join(home, "repos.json"))).toMatchObject({
      version: 5,
      repositories: [{ id: "pricing-service", remoteUrl: remote.url }],
    });
    expect((await ok("repo", "list", "--tag", "backend")).repositories).toHaveLength(1);
    expect((await ok("repo", "list", "--tag", "frontend")).repositories).toHaveLength(0);
  });

  it("reads a clone's only remote, resolving a local path remote to a file URL", async () => {
    useHome();
    const remote = createRemote("user-service");
    // Spaces are common in local paths and must not be mistaken for URL syntax errors.
    const root = createTempDir();
    const bare = path.join(root, "shared repos", "user-service.git");
    const clone = path.join(root, "my projects", "clone");
    git(root, "clone", "--quiet", "--bare", remote.bare, bare);
    git(root, "clone", "--quiet", bare, clone);
    const cloneBefore = snapshot(path.join(clone, ".git"));
    const added = await ok("repo", "add", clone);
    expect(added.source).toEqual({ kind: "clone", remote: "origin" });
    expect(added.repository).toMatchObject({
      id: "user-service",
      remoteUrl: pathToFileURL(bare).href,
    });
    preserved(cloneBefore);
  });

  it("treats aliases of one local repository as the same remote", async () => {
    const home = useHome();
    const remote = createRemote("svc");
    const alias = path.join(createTempDir(), "alias");
    symlinkSync(path.dirname(remote.bare), alias, "junction");
    const viaAlias = pathToFileURL(path.join(alias, "svc.git")).href;
    const added = await ok("repo", "add", viaAlias);
    expect(added.repository.remoteUrl).toBe(remote.url);
    const registry = readJson(path.join(home, "repos.json"));
    expect(await fail("repo", "add", remote.url, "--id", "other")).toMatchObject({
      reason: "repo-exists",
    });
    expect(await ok("repo", "add", remote.url)).toMatchObject({ action: "already-registered" });
    const clone = path.join(createTempDir(), "clone");
    git(path.dirname(clone), "clone", "--quiet", path.join(alias, "svc.git"), clone);
    expect(await fail("repo", "add", clone, "--id", "other")).toMatchObject({
      reason: "repo-exists",
    });
    expect(readJson(path.join(home, "repos.json"))).toEqual(registry);
  });

  it("requires --remote when a clone has several remotes", async () => {
    useHome();
    const origin = createRemote("svc");
    const upstream = createRemote("svc-upstream");
    const clone = path.join(createTempDir(), "svc");
    git(path.dirname(clone), "clone", "--quiet", origin.bare, clone);
    git(clone, "remote", "add", "upstream", upstream.bare);
    expect(await fail("repo", "add", clone)).toMatchObject({ reason: "ambiguous-remote" });
    const added = await ok("repo", "add", clone, "--remote", "upstream", "--id", "svc");
    expect(added.repository.remoteUrl).toBe(upstream.url);
    expect(await fail("repo", "add", clone, "--remote", "missing")).toMatchObject({
      reason: "invalid-arguments",
    });
  });

  it.each([
    ["https://user:secret@example.com/team/app.git"],
    ["https://token@example.com/team/app.git"],
    ["ssh://git:secret@example.com/team/app.git"],
  ])("refuses credentials in %s without echoing them", async (url) => {
    const home = useHome();
    const error = await fail("repo", "add", url);
    expect(error.reason).toBe("invalid-arguments");
    expect(error.message).not.toContain("secret");
    expect(error.message).not.toContain("token");
    expect(existsSync(home)).toBe(false);
  });

  it("accepts SSH users and derives a portable id", async () => {
    useHome();
    const added = await ok("repo", "add", "git@github.com:Team/Pricing-Service.git", "--dry-run");
    expect(added).toMatchObject({
      dryRun: true,
      repository: { id: "pricing-service", remoteUrl: "git@github.com:Team/Pricing-Service.git" },
    });
    expect((await ok("repo", "list")).repositories).toEqual([]);
  });

  it("treats a repeated registration as a no-op and refuses id or remote collisions", async () => {
    useHome();
    const remote = createRemote("api");
    const other = createRemote("api-fork");
    await ok("repo", "add", remote.url);
    expect((await ok("repo", "add", remote.url)).action).toBe("already-registered");
    expect(await fail("repo", "add", remote.url, "--base", "develop")).toMatchObject({
      reason: "repo-exists",
    });
    expect(await fail("repo", "add", other.url, "--id", "api")).toMatchObject({
      reason: "repo-exists",
    });
    expect(await fail("repo", "add", remote.url, "--id", "api2")).toMatchObject({
      reason: "repo-exists",
    });
    expect(await fail("repo", "add", "https://example.com/CON.git")).toMatchObject({
      reason: "invalid-arguments",
    });
    expect(await fail("repo", "add", remote.url, "--id", "x", "--base", "bad..name")).toMatchObject(
      { reason: "invalid-arguments" }
    );
  });

  it("changes defaults for future workspaces with repo set", async () => {
    useHome();
    const remote = createRemote("web");
    await ok("repo", "add", remote.url, "--tag", "a");
    const updated = await ok(
      "repo",
      "set",
      "web",
      "--base",
      "develop",
      "--add-tag",
      "b",
      "--remove-tag",
      "a"
    );
    expect(updated.repository).toMatchObject({ baseBranch: "develop", tags: ["b"] });
    const cleared = await ok("repo", "set", "web", "--clear-base");
    expect(cleared.repository.baseBranch).toBeUndefined();
    expect(await fail("repo", "set", "web")).toMatchObject({ reason: "invalid-arguments" });
    expect(await fail("repo", "set", "nope", "--add-tag", "x")).toMatchObject({
      reason: "repo-missing",
    });
  });

  it("unregisters only unused repositories and keeps their store for the same remote", async () => {
    const home = useHome();
    const remote = createRemote("svc");
    const other = createRemote("elsewhere");
    await ok("repo", "add", remote.url);
    await ok("create", "T-1", "--repo", "svc");
    expect(await fail("repo", "remove", "svc")).toMatchObject({ reason: "repo-in-use" });
    await ok("remove", "T-1");
    const store = storeOf(home, "svc");
    const storeBefore = snapshot(store);
    expect((await ok("repo", "remove", "svc", "--dry-run")).dryRun).toBe(true);
    expect((await ok("repo", "list")).repositories).toHaveLength(1);
    await ok("repo", "remove", "svc");
    expect((await ok("repo", "list")).repositories).toHaveLength(0);
    preserved(storeBefore);
    // The retained store is never repointed at another remote.
    expect(await fail("repo", "add", other.url, "--id", "svc")).toMatchObject({
      reason: "repo-exists",
    });
    preserved(storeBefore);
    const again = await ok("repo", "add", remote.url);
    expect(again.repository.store).toEqual({ path: store, initialized: true });
  });
});

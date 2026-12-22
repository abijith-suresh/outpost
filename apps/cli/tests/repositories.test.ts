import { renameSync, symlinkSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createRemote,
  createTempDir,
  existsSync,
  fail,
  git,
  mkdirSync,
  ok,
  path,
  preserved,
  readFileSync,
  readJson,
  snapshot,
  start,
  storeOf,
  useHome,
  writeFileSync,
} from "./helpers.ts";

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
        defaultBranch: "main",
        tags: ["backend"],
        store: { path: storeOf(home, "pricing-service"), initialized: false },
      },
    });
    expect(existsSync(storeOf(home, "pricing-service"))).toBe(false);
    preserved(remoteBefore);
    expect(readJson(path.join(home, "repos.json"))).toMatchObject({
      version: 6,
      repositories: [{ id: "pricing-service", remoteUrl: remote.url, defaultBranch: "main" }],
    });
    expect((await ok("repo", "list", "--tag", "backend")).repositories).toHaveLength(1);
    expect((await ok("repo", "list", "--tag", "frontend")).repositories).toHaveLength(0);
  });

  it("checks the remote once unless offline, and refreshes its default branch on every fetch", async () => {
    const home = useHome();
    const remote = createRemote("svc", { branches: ["trunk"] });
    const missing = `${remote.url}-missing`;
    const unreachable = await fail("repo", "add", missing, "--id", "gone");
    expect(unreachable).toMatchObject({ reason: "fetch-failed" });
    expect(unreachable.message).not.toContain("\n");
    expect(existsSync(path.join(home, "repos.json"))).toBe(false);
    const offline = await ok("repo", "add", remote.url, "--offline");
    expect(offline.repository).not.toHaveProperty("defaultBranch");
    const preview = await ok("create", "T-1", "--repo", "svc", "--dry-run");
    expect(preview.members[0].base).toBeNull();
    const text = await start(["create", "T-1", "--repo", "svc", "--dry-run"]).result;
    expect(text.stdout).toContain("svc  from the remote's default branch");
    await ok("create", "T-1", "--repo", "svc");
    expect((await ok("repo", "list")).repositories[0].defaultBranch).toBe("main");
    git(remote.bare, "symbolic-ref", "HEAD", "refs/heads/trunk");
    await ok("remove", "T-1");
    expect((await ok("repo", "list")).repositories[0].defaultBranch).toBe("trunk");
    expect((await ok("create", "T-2", "--repo", "svc", "--dry-run")).members[0].base).toBe("trunk");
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
    const relative = await start(["repo", "add", ".", "--json"], { cwd: clone }).result;
    expect(JSON.parse(relative.stdout).data.action).toBe("already-registered");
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
    expect(await fail("repo", "add", clone)).toMatchObject({
      reason: "ambiguous-remote",
      remotes: ["origin", "upstream"],
    });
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

  it("refuses SSH addresses that could carry a password or token", async () => {
    useHome();
    for (const url of [
      "me:secret@example.com:app.git",
      "me:secret@example.com/team/app.git",
      "git@example.com:app.git?t=secret",
      "https::https://me:secret@example.com/app.git",
    ])
      expect(JSON.stringify(await fail("repo", "add", url))).not.toContain("secret");
    expect((await ok("repo", "list")).repositories).toEqual([]);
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
    const remote = createRemote("web", { branches: ["develop"] });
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

  it("removes only unused repositories and keeps their store for the same remote", async () => {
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

  it("refuses a foreign directory at the store path without touching it", async () => {
    const home = useHome();
    const remote = createRemote("svc");
    await ok("repo", "add", remote.url);
    const store = storeOf(home, "svc");
    mkdirSync(store, { recursive: true });
    writeFileSync(path.join(store, "keep.txt"), "mine\n");
    expect(await fail("create", "T-1", "--repo", "svc")).toMatchObject({
      reason: "invalid-state",
    });
    expect(readFileSync(path.join(store, "keep.txt"), "utf8")).toBe("mine\n");
  });

  it("refuses a tampered store whose proof keys are duplicated, missing or not bare", async () => {
    const home = useHome();
    const remote = createRemote("svc");
    await ok("repo", "add", remote.url);
    await ok("create", "T-1", "--repo", "svc");
    const store = storeOf(home, "svc");

    // Even repeating the same marker value must fail: --get would silently return one of them.
    git(store, "config", "--add", "outpost.repository", "svc");
    expect(await fail("create", "T-2", "--repo", "svc")).toMatchObject({
      reason: "invalid-state",
    });
    git(store, "config", "--unset-all", "outpost.repository");
    git(store, "config", "outpost.repository", "svc");

    git(store, "config", "--add", "remote.origin.url", "https://example.invalid/other.git");
    expect(await fail("create", "T-2", "--repo", "svc")).toMatchObject({ reason: "repo-exists" });
    git(store, "config", "--unset-all", "remote.origin.url");
    git(store, "config", "remote.origin.url", remote.url);

    git(store, "config", "--unset-all", "outpost.repository");
    expect(await fail("create", "T-2", "--repo", "svc")).toMatchObject({
      reason: "invalid-state",
    });
    git(store, "config", "outpost.repository", "svc");

    git(store, "config", "core.bare", "false");
    expect(await fail("create", "T-2", "--repo", "svc")).toMatchObject({
      reason: "invalid-state",
    });
    git(store, "config", "core.bare", "true");
    expect((await ok("create", "T-2", "--repo", "svc")).ticket).toBe("T-2");
  });
});

describe("default base verification", () => {
  it("saves only a base that is a live branch on the remote, without cloning", async () => {
    const home = useHome();
    // GitLab-style: production follows HEAD (master), new work starts from develop.
    const remote = createRemote("billing", { branches: ["master", "develop"], head: "master" });
    // Ref patterns match by tail, so this branch must not count as "release".
    remote.push("tail.txt", "tail\n", "team/refs/heads/release");
    const registry = path.join(home, "repos.json");

    expect(await fail("repo", "add", remote.url, "--base", "nope")).toMatchObject({
      reason: "base-missing",
      message: "The remote of billing has no branch nope.",
    });
    expect(await fail("repo", "add", remote.url, "--base", "release")).toMatchObject({
      reason: "base-missing",
    });
    expect(existsSync(registry)).toBe(false);

    const remoteBefore = snapshot(remote.bare);
    const added = await ok("repo", "add", remote.url, "--base", "develop");
    expect(added.repository).toMatchObject({
      baseBranch: "develop",
      store: { initialized: false },
    });
    expect(existsSync(storeOf(home, "billing"))).toBe(false);
    preserved(remoteBefore);
    // The remote HEAD is never changed.
    expect(git(remote.bare, "symbolic-ref", "HEAD")).toBe("refs/heads/master");

    const saved = readJson(registry);
    expect(await fail("repo", "set", "billing", "--base", "nope")).toMatchObject({
      reason: "base-missing",
    });
    expect(readJson(registry)).toEqual(saved);
    expect((await ok("repo", "set", "billing", "--base", "master")).repository.baseBranch).toBe(
      "master"
    );
    expect(existsSync(storeOf(home, "billing"))).toBe(false);
    // A per-ticket base still overrides the default.
    await ok("repo", "set", "billing", "--base", "develop");
    const hotfix = await ok("create", "HOT-1", "--repo", "billing", "--base", "master");
    expect(hotfix.members[0]).toMatchObject({
      base: "master",
      baseCommit: git(remote.bare, "rev-parse", "master"),
    });
    expect((await ok("create", "DEV-1", "--repo", "billing")).members[0].base).toBe("develop");
  });

  it("reports an unreachable remote apart from a missing branch and keeps prior state", async () => {
    const home = useHome();
    const remote = createRemote("svc", { branches: ["develop"] });
    await ok("repo", "add", remote.url, "--base", "main", "--tag", "api");
    const registry = path.join(home, "repos.json");
    const saved = readJson(registry);
    renameSync(remote.bare, `${remote.bare}.away`);

    const unreachable = await fail("repo", "set", "svc", "--base", "develop", "--add-tag", "x");
    expect(unreachable).toMatchObject({ reason: "fetch-failed", retryable: true });
    expect(unreachable.message).toMatch(/^Couldn't reach the remote of svc: .+\.$/);
    expect(unreachable.message).not.toContain("\n");
    expect(readJson(registry)).toEqual(saved);
    expect(await fail("repo", "add", `${remote.url}-other`, "--base", "main")).toMatchObject({
      reason: "fetch-failed",
    });
    expect(readJson(registry)).toEqual(saved);
  });

  it("ignores the local Git configuration of the directory it runs from", async () => {
    useHome();
    const remote = createRemote("svc", { branches: ["develop"] });
    // A repository around the caller rewrites this remote to one that does not exist.
    const caller = createTempDir();
    git(caller, "init", "--quiet");
    git(caller, "config", `url.${remote.url}-missing.insteadOf`, remote.url);
    const { stdout } = await start(["repo", "add", remote.url, "--base", "develop", "--json"], {
      cwd: caller,
    }).result;
    const added = JSON.parse(stdout).data;
    expect(added.repository.baseBranch).toBe("develop");
  });

  it("never prints credentials that Git configuration adds to a remote URL", async () => {
    useHome();
    // Port 9 on loopback refuses at once; insteadOf injects credentials Git may echo.
    process.env.GIT_CONFIG_COUNT = "1";
    process.env.GIT_CONFIG_KEY_0 = "url.https://user:hunter2@127.0.0.1:9/.insteadOf";
    process.env.GIT_CONFIG_VALUE_0 = "https://127.0.0.1:9/";
    const url = "https://127.0.0.1:9/team/app.git";
    const registration = await fail("repo", "add", url, "--base", "main");
    expect(registration.reason).toBe("fetch-failed");
    expect(JSON.stringify(registration)).not.toContain("hunter2");

    expect(await fail("repo", "add", url)).toMatchObject({ reason: "fetch-failed" });
    await ok("repo", "add", url, "--offline");
    // A trace includes the rewritten URL even when Git hides it in the fatal message.
    const trace = path.join(createTempDir(), "trace");
    process.env.GIT_TRACE = trace;
    for (const base of [[], ["--base", "main"]]) {
      const error = await fail("create", "T-1", "--repo", "app", ...base);
      expect(error.reason).toBe("fetch-failed");
      expect(error.message).toContain(
        base.length ? "Couldn't fetch main for app" : "Couldn't reach the remote of app"
      );
      expect(error.message).toContain("127.0.0.1:9");
      expect(JSON.stringify(error)).not.toContain("hunter2");
    }
    expect(existsSync(trace)).toBe(false);
  });

  it("keeps tag edits, clearing, default-less and dry-run registration and offline create off the network", async () => {
    const home = useHome();
    const remote = createRemote("web", { branches: ["develop"] });
    const other = createRemote("api");
    await ok("repo", "add", remote.url, "--base", "develop");
    await ok("create", "T-1", "--repo", "web");
    // From here on the remotes cannot be reached; none of these commands may need them.
    renameSync(remote.bare, `${remote.bare}.away`);
    renameSync(other.bare, `${other.bare}.away`);

    await ok("repo", "set", "web", "--add-tag", "frontend");
    await ok("repo", "set", "web", "--base", "develop");
    expect(
      (await ok("repo", "add", other.url, "--base", "anything", "--dry-run")).repository
    ).toMatchObject({ baseBranch: "anything" });
    await ok("repo", "add", other.url, "--tag", "backend", "--offline");
    expect((await ok("create", "T-2", "--repo", "web", "--offline")).members[0].base).toBe(
      "develop"
    );
    await ok("repo", "set", "web", "--clear-base");
    expect(readJson(path.join(home, "repos.json")).repositories[0]).not.toHaveProperty(
      "baseBranch"
    );
    // A normal online create still fetches, so it fails rather than falling back.
    expect(await fail("create", "T-3", "--repo", "api")).toMatchObject({ reason: "fetch-failed" });
  });
});

import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  existsSync,
  git,
  ok,
  partial,
  path,
  preserved,
  readFileSync,
  readJson,
  snapshot,
  storeOf,
} from "./helpers.ts";
import { workspace } from "./removal.ts";

describe("remove refusals", () => {
  it("refuses dirty, untracked or ignored work in any member before touching any member", async () => {
    const w = await workspace();
    writeFileSync(path.join(w.pathOf("b"), ".gitignore"), ".env\n");
    git(w.pathOf("b"), "add", ".gitignore");
    git(
      w.pathOf("b"),
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@e.invalid",
      "commit",
      "--quiet",
      "-m",
      "ignore"
    );
    writeFileSync(path.join(w.pathOf("b"), ".env"), "SECRET=1\n");
    const before = snapshot(w.created.path);
    const preview = await partial("remove", "TCK-1", "--dry-run");
    expect(preview.status).toBe("blocked");
    expect(preview.blockers).toEqual([expect.objectContaining({ member: "b", code: "dirty" })]);
    expect(preview.members[1].changes.ignored).toBe(1);
    const blocked = await partial("remove", "TCK-1");
    expect(blocked.status).toBe("blocked");
    preserved(before);
    expect(readFileSync(path.join(w.pathOf("b"), ".env"), "utf8")).toBe("SECRET=1\n");
  });

  it("never removes locked or foreign worktrees, even with --force", async () => {
    const w = await workspace();
    git(storeOf(w.home, "a"), "worktree", "lock", w.pathOf("a"));
    const locked = await partial("remove", "TCK-1", "--force");
    expect(locked.blockers).toEqual([expect.objectContaining({ member: "a", code: "locked" })]);
    // A locked worktree whose folder is gone, as on an unmounted drive, is still locked.
    const away = `${w.pathOf("a")}-away`;
    renameSync(w.pathOf("a"), away);
    const unmounted = await partial("remove", "TCK-1", "--force");
    expect(unmounted.blockers).toEqual([expect.objectContaining({ member: "a", code: "locked" })]);
    renameSync(away, w.pathOf("a"));
    git(storeOf(w.home, "a"), "worktree", "unlock", w.pathOf("a"));
    rmSync(w.pathOf("b"), { recursive: true, force: true });
    git(w.created.path, "init", "--quiet", "b");
    writeFileSync(path.join(w.pathOf("b"), "mine.txt"), "user\n");
    const foreign = await partial("remove", "TCK-1", "--force");
    expect(foreign.blockers).toEqual([expect.objectContaining({ member: "b", code: "foreign" })]);
    expect(existsSync(w.pathOf("a"))).toBe(true);
    expect(readFileSync(path.join(w.pathOf("b"), "mine.txt"), "utf8")).toBe("user\n");
  });

  it("reports locks on missing pending and retained checkouts before considering removal", async () => {
    const w = await workspace();
    const manifest = readJson(w.manifestFile);
    manifest.members[0].state = "pending";
    manifest.members[1].state = "retained";
    writeFileSync(w.manifestFile, JSON.stringify(manifest));
    for (const id of ["a", "b"]) {
      git(storeOf(w.home, id), "worktree", "lock", "--reason", "external disk", w.pathOf(id));
      renameSync(w.pathOf(id), `${w.pathOf(id)}-away`);
    }
    const status = await partial("status", "TCK-1");
    expect(status.members).toMatchObject([
      { id: "a", state: "pending", locked: true },
      { id: "b", state: "retained", locked: true },
    ]);
    const result = await partial("remove", "TCK-1", "--force");
    expect(result.blockers).toMatchObject([
      { member: "a", code: "unconfirmed" },
      { member: "b", code: "locked" },
    ]);
    expect(readJson(w.manifestFile)).toEqual(manifest);
  });

  it("stops when a later checkout changes after the first member is removed", async () => {
    const w = await workspace();
    const store = storeOf(w.home, "a");
    // A committed ref transaction is after A's worktree removal, before B's final check.
    git(store, "config", "core.hooksPath", path.join(store, "hooks"));
    writeFileSync(
      path.join(store, "hooks", "reference-transaction"),
      `#!/bin/sh
if test "$1" = committed && ! test -e ../../worktrees/TCK-1/a; then
  echo late > ../../worktrees/TCK-1/b/late.txt
fi
`,
      { mode: 0o755 }
    );
    const result = await partial("remove", "TCK-1");
    expect(result).toMatchObject({
      status: "partial",
      blockers: [{ member: "b", code: "changed" }],
      members: [{ worktree: "removed" }, { worktree: "kept" }],
    });
    expect(readFileSync(path.join(w.pathOf("b"), "late.txt"), "utf8")).toBe("late\n");
    expect(readJson(w.manifestFile).members).toEqual([
      expect.objectContaining({ id: "b", state: "active" }),
    ]);
  });

  it("refuses a detached or switched checkout even with --force and touches no member", async () => {
    const w = await workspace();
    const records = snapshot(path.join(w.home, "workspaces"));
    git(w.pathOf("a"), "switch", "--quiet", "--detach");
    const orphan = w.commit("a", "only-here.txt");
    const detached = await partial("remove", "TCK-1", "--force");
    expect(detached.blockers).toEqual([expect.objectContaining({ member: "a", code: "detached" })]);
    git(w.pathOf("a"), "switch", "--quiet", "-c", "other");
    const switched = await partial("remove", "TCK-1", "--force");
    expect(switched.blockers).toEqual([
      expect.objectContaining({ member: "a", code: "wrong-branch" }),
    ]);
    expect(git(w.pathOf("a"), "rev-parse", "HEAD")).toBe(orphan);
    expect(existsSync(w.pathOf("b"))).toBe(true);
    preserved(records);
  });

  it("rechecks every member after fetching, so work added meanwhile blocks all removal", async () => {
    const w = await workspace();
    writeFileSync(path.join(storeOf(w.home, "b"), "info", "exclude"), ".env\n");
    const env = path.join(w.pathOf("b"), ".env");
    const store = storeOf(w.home, "a");
    w.remotes.a.push("advance", "new base");
    git(store, "config", "core.hooksPath", path.join(store, "hooks"));
    writeFileSync(
      path.join(store, "hooks", "reference-transaction"),
      `#!/bin/sh
if test "$1" = committed; then echo SECRET=1 > ../../worktrees/TCK-1/b/.env; fi
`,
      { mode: 0o755 }
    );
    const blocked = await partial("remove", "TCK-1");
    expect(blocked.blockers).toEqual([expect.objectContaining({ member: "b", code: "dirty" })]);
    expect(blocked.members[1].changes).toMatchObject({ ignored: 1 });
    expect(readFileSync(env, "utf8")).toBe("SECRET=1\n");
    expect(existsSync(w.pathOf("a"))).toBe(true);
    expect(readJson(w.manifestFile).members).toHaveLength(2);
  });

  it("refuses a store whose origin no longer matches the workspace and fetches nothing", async () => {
    const w = await workspace();
    w.commit("a");
    // Another repository with shared history that already contains the ticket commit.
    const other = path.join(path.dirname(w.remotes.a.bare), "other.git");
    git(path.dirname(other), "clone", "--quiet", "--bare", w.remotes.a.bare, other);
    git(w.pathOf("a"), "push", "--quiet", other, "HEAD:refs/heads/main");
    git(storeOf(w.home, "a"), "config", "remote.origin.url", pathToFileURL(other).href);
    const status = await partial("status", "TCK-1");
    expect(status.members[0].blockers).toEqual([expect.objectContaining({ code: "untrusted" })]);
    const tip = w.branchOf("a");
    const blocked = await partial("remove", "TCK-1", "--force");
    expect(blocked.blockers).toEqual([expect.objectContaining({ member: "a", code: "untrusted" })]);
    expect(w.branchOf("a")).toBe(tip);
    expect(existsSync(w.pathOf("a"))).toBe(true);
    expect(existsSync(w.pathOf("b"))).toBe(true);
  });

  it("finds edits that index flags or a stale filesystem monitor hide from Git", async () => {
    const w = await workspace();
    const file = path.join(w.pathOf("a"), "README.md");
    const original = readFileSync(file, "utf8");
    const refuses = async () => {
      writeFileSync(file, "local edit\n");
      const blocked = await partial("remove", "TCK-1");
      expect(blocked.blockers).toEqual([expect.objectContaining({ member: "a", code: "dirty" })]);
      writeFileSync(file, original);
    };
    for (const flag of ["skip-worktree", "assume-unchanged"]) {
      git(w.pathOf("a"), "update-index", `--${flag}`, "README.md");
      await refuses();
      git(w.pathOf("a"), "update-index", `--no-${flag}`, "README.md");
    }
    const monitor = path.join(storeOf(w.home, "a"), "hooks", "monitor");
    writeFileSync(monitor, "#!/bin/sh\nprintf 'token\\0'\n", { mode: 0o755 });
    git(storeOf(w.home, "a"), "config", "core.fsmonitor", monitor);
    git(w.pathOf("a"), "status");
    await refuses();
    expect((await ok("remove", "TCK-1")).status).toBe("removed");
  });

  it("protects worktrees nested in a member, and asks before deleting submodule commits", async () => {
    const w = await workspace();
    const nested = path.join(w.pathOf("a"), ".agent", "other");
    git(w.pathOf("a"), "worktree", "add", "--quiet", "-b", "other", nested);
    const blocked = await partial("remove", "TCK-1", "--force");
    expect(blocked.blockers).toEqual([expect.objectContaining({ member: "a", code: "foreign" })]);
    git(w.pathOf("a"), "worktree", "remove", nested);
    rmSync(path.join(w.pathOf("a"), ".agent"), { recursive: true });
    mkdirSync(path.join(git(w.pathOf("a"), "rev-parse", "--absolute-git-dir"), "modules"));
    const submodule = await partial("remove", "TCK-1");
    expect(submodule.blockers).toEqual([expect.objectContaining({ member: "a", code: "dirty" })]);
    expect((await ok("remove", "TCK-1", "--force")).status).toBe("removed");
  });

  it("keeps commits reachable when a detached checkout is moved away", async () => {
    const w = await workspace();
    git(w.pathOf("a"), "switch", "--quiet", "--detach");
    const orphan = w.commit("a");
    const moved = `${w.pathOf("a")}-moved`;
    renameSync(w.pathOf("a"), moved);
    const blocked = await partial("remove", "TCK-1", "--force");
    expect(blocked.blockers).toEqual([expect.objectContaining({ member: "a", code: "unknown" })]);
    expect(git(moved, "rev-parse", "HEAD")).toBe(orphan);
  });
});

import { rmSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { existsSync, fail, git, ok, partial, path, readJson, storeOf, wrapGit } from "./helpers.ts";
import { workspace } from "./removal.ts";

describe("remove branches", () => {
  it("keeps unmerged and squash-merged branches recorded until a later removal proves the merge", async () => {
    const w = await workspace();
    const tip = w.commit("a");
    // A squash merge puts the same content on main under a different commit.
    w.remotes.a.push("work.txt", "a work.txt\n");
    const first = await ok("remove", "TCK-1");
    expect(first.members[0].branch).toMatchObject({ outcome: "kept", reason: "not-merged", tip });
    expect(first.members[1].branch).toMatchObject({ outcome: "deleted", reason: "merged" });
    expect(first.manifest).toBe("kept");
    expect(existsSync(w.created.path)).toBe(false);
    expect(readJson(w.manifestFile).members).toEqual([
      expect.objectContaining({ id: "a", state: "retained" }),
    ]);
    const status = await partial("status", "TCK-1");
    expect(status.members[0]).toMatchObject({
      state: "retained",
      branchTip: tip,
      blockers: [{ code: "worktree-removed" }],
    });
    expect(await fail("create", "TCK-1", "--repo", "a")).toMatchObject({
      reason: "workspace-exists",
    });
    expect(w.branchOf("a")).toBe(tip);
    // The real merge lands; the next removal verifies it and finishes.
    git(
      storeOf(w.home, "a"),
      "push",
      "--quiet",
      "--force",
      w.remotes.a.bare,
      `${tip}:refs/heads/main`
    );
    const second = await ok("remove", "TCK-1");
    expect(second).toMatchObject({
      manifest: "deleted",
      members: [{ branch: { outcome: "deleted", reason: "merged" } }],
    });
    expect(w.branchOf("a")).toBeNull();
  });

  it("keeps every branch offline or when the base cannot be fetched", async () => {
    const w = await workspace();
    const offline = await ok("remove", "TCK-1", "--offline");
    expect(offline.members.map((m: { branch: { reason: string } }) => m.branch.reason)).toEqual([
      "offline",
      "offline",
    ]);
    expect(existsSync(w.created.path)).toBe(false);
    rmSync(w.remotes.a.bare, { recursive: true, force: true });
    // A failed check exits 1 so the caller retries; an unmerged branch alone does not.
    const retry = await partial("remove", "TCK-1");
    expect(
      retry.members.map((m: { branch: { outcome: string; reason?: string } }) => [
        m.branch.outcome,
        m.branch.reason,
      ])
    ).toEqual([
      ["kept", "fetch-failed"],
      ["deleted", "merged"],
    ]);
    expect(readJson(w.manifestFile).members).toEqual([
      expect.objectContaining({ id: "a", state: "retained" }),
    ]);
  });

  it("discards work with --force but keeps unmerged branches unless each tip is approved", async () => {
    const w = await workspace();
    const tipA = w.commit("a");
    const tipB = w.commit("b");
    writeFileSync(path.join(w.pathOf("a"), "scratch.txt"), "draft\n");
    const forced = await ok("remove", "TCK-1", "--force");
    expect(
      forced.members.map((m: { worktree: string; branch: { outcome: string } }) => [
        m.worktree,
        m.branch.outcome,
      ])
    ).toEqual([
      ["removed", "kept"],
      ["removed", "kept"],
    ]);
    expect([w.branchOf("a"), w.branchOf("b")]).toEqual([tipA, tipB]);
    // Approval names an exact tip; a stale approval deletes nothing.
    const stale = await ok(
      "remove",
      "TCK-1",
      "--discard-branch",
      `a=${"0".repeat(40)}`,
      "--offline"
    );
    expect(stale.members[0].branch).toMatchObject({ outcome: "kept", reason: "approval-stale" });
    const approved = await ok("remove", "TCK-1", "--discard-branch", `a=${tipA}`, "--offline");
    expect(
      approved.members.map((m: { branch: { outcome: string; reason: string } }) => [
        m.branch.outcome,
        m.branch.reason,
      ])
    ).toEqual([
      ["deleted", "approved"],
      ["kept", "offline"],
    ]);
    expect([w.branchOf("a"), w.branchOf("b")]).toEqual([null, tipB]);
    expect(await fail("remove", "TCK-1", "--discard-branch", `zzz=${tipB}`)).toMatchObject({
      reason: "invalid-arguments",
    });
    expect(await fail("remove", "TCK-1", "--discard-branch", "b=abc")).toMatchObject({
      reason: "invalid-arguments",
    });
  });

  it("keeps a retained branch checked out elsewhere even with exact approval", async () => {
    const w = await workspace();
    const tip = w.commit("a");
    await ok("remove", "TCK-1", "--offline");
    const other = path.join(w.home, "other");
    git(storeOf(w.home, "a"), "worktree", "add", "--quiet", other, "feat/TCK-1");
    const result = await ok(
      "remove",
      "TCK-1",
      "--force",
      "--offline",
      "--discard-branch",
      `a=${tip}`
    );
    expect(result.members[0].branch).toMatchObject({ outcome: "kept", reason: "checked-out" });
    expect(w.branchOf("a")).toBe(tip);
    expect(git(other, "rev-parse", "HEAD")).toBe(tip);
  });

  it.skipIf(process.platform === "win32")(
    "proves merges against the commit it fetched, not a remote-tracking ref moved later",
    async () => {
      const w = await workspace();
      const tip = w.commit("a");
      const store = storeOf(w.home, "a");
      const fetched = w.remotes.a.push("advance", "new base");
      wrapGit(`if test "$4" = merge-base; then
  PATH="$TEST_PATH" git -C "${store}" update-ref refs/remotes/origin/main ${tip} ${fetched}
fi`);
      const removed = await ok("remove", "TCK-1");
      expect(git(store, "rev-parse", "refs/remotes/origin/main")).toBe(tip);
      expect(removed.members[0].branch).toMatchObject({ outcome: "kept", reason: "not-merged" });
      expect(w.branchOf("a")).toBe(tip);
    }
  );

  it("never deletes through a symbolic ticket branch", async () => {
    const w = await workspace();
    w.commit("a");
    w.merge("a");
    await ok("remove", "TCK-1", "--offline");
    const store = storeOf(w.home, "a");
    const tip = w.branchOf("a") as string;
    git(store, "update-ref", "refs/heads/keep", tip);
    git(store, "update-ref", "-d", "refs/heads/feat/TCK-1");
    git(store, "symbolic-ref", "refs/heads/feat/TCK-1", "refs/heads/keep");
    const removed = await ok("remove", "TCK-1");
    expect(removed.members[0].branch).toMatchObject({ outcome: "kept", reason: "symbolic-ref" });
    expect(git(store, "rev-parse", "refs/heads/keep")).toBe(tip);
  });

  it("never changes another repository that discovery finds inside the store", async () => {
    const w = await workspace();
    w.commit("a");
    await ok("remove", "TCK-1", "--offline");
    const other = path.join(path.dirname(w.remotes.a.bare), "other");
    git(path.dirname(other), "clone", "--quiet", w.remotes.a.bare, other);
    git(other, "branch", "feat/TCK-1");
    const tip = w.branchOf("a");
    const link = path.join(storeOf(w.home, "a"), ".git");
    writeFileSync(link, `gitdir: ${path.join(other, ".git")}\n`);
    const kept = await ok("remove", "TCK-1");
    expect(kept.members[0].branch).toMatchObject({ outcome: "kept", reason: "not-merged", tip });
    expect(git(other, "rev-parse", "feat/TCK-1")).toBe(git(other, "rev-parse", "main"));
    rmSync(link);
    expect(w.branchOf("a")).toBe(tip);
  });

  it("ignores extra fetch mappings and replacement history when proving a merge", async () => {
    const w = await workspace();
    const tip = w.commit("a");
    const store = storeOf(w.home, "a");
    const main = w.remotes.a.push("advance", "new base");
    git(store, "fetch", "--quiet", "origin", "main");
    git(store, "replace", "--graft", main, tip);
    git(store, "config", "remote.origin.fetch", "+refs/heads/main:refs/heads/feat/TCK-1");
    const removed = await ok("remove", "TCK-1");
    expect(removed.members[0].branch).toMatchObject({ outcome: "kept", reason: "not-merged", tip });
    expect(w.branchOf("a")).toBe(tip);
  });

  it.skipIf(process.platform === "win32")(
    "keeps a branch that moves just before deletion, and one whose commit is unreadable",
    async () => {
      const w = await workspace();
      const tip = w.commit("a");
      const store = storeOf(w.home, "a");
      const base = git(store, "rev-parse", "origin/main");
      wrapGit(`if test "$4" = update-ref; then
  PATH="$TEST_PATH" git -C "${store}" update-ref refs/heads/feat/TCK-1 ${base}
fi`);
      const raced = await ok("remove", "TCK-1", "--offline", "--discard-branch", `a=${tip}`);
      expect(raced.members[0].branch).toMatchObject({ outcome: "kept", reason: "approval-stale" });
      expect(w.branchOf("a")).toBe(base);
      process.env.PATH = process.env.TEST_PATH;
      git(store, "update-ref", "refs/heads/feat/TCK-1", tip);
      rmSync(path.join(store, "objects", tip.slice(0, 2), tip.slice(2)));
      expect(await partial("remove", "TCK-1")).toMatchObject({
        manifest: "kept",
        members: [{ branch: { outcome: "kept", reason: "fetch-failed" } }, {}],
      });
      expect(w.branchOf("a")).toBe(tip);
    }
  );
});

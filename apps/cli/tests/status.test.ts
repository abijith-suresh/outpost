import { rmSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createRemote,
  fail,
  git,
  ok,
  partial,
  path,
  preserved,
  snapshot,
  storeOf,
  useHome,
} from "./helpers.ts";

async function workspace(ticket = "TCK-1") {
  const home = useHome();
  const a = createRemote("a");
  const b = createRemote("b");
  await ok("repo", "add", a.url);
  await ok("repo", "add", b.url);
  const created = await ok("create", ticket, "--repo", "a", "--repo", "b");
  return { home, a, b, created, pathOf: (id: string) => path.join(created.path, id) };
}

describe("status", () => {
  it("reports a ready workspace with paths, branches, base and HEAD", async () => {
    const { home, created } = await workspace();
    const status = await ok("status", "TCK-1");
    expect(status).toMatchObject({
      ticket: "TCK-1",
      path: created.path,
      branch: "feat/TCK-1",
      ready: true,
      agents: "generated",
    });
    expect(status.members[0]).toEqual({
      id: "a",
      state: "active",
      path: created.members[0].path,
      store: storeOf(home, "a"),
      worktree: "present",
      locked: false,
      expectedBranch: "feat/TCK-1",
      branch: "feat/TCK-1",
      head: created.members[0].baseCommit,
      branchTip: created.members[0].baseCommit,
      base: { branch: "main", commit: created.members[0].baseCommit },
      commits: 0,
      changes: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, ignored: 0 },
      blockers: [],
    });
  });

  it("counts staged, unstaged, untracked and ignored work even when Git config hides it", async () => {
    const { pathOf } = await workspace();
    const a = pathOf("a");
    git(a, "config", "status.showUntrackedFiles", "no");
    writeFileSync(path.join(a, ".gitignore"), ".env\n");
    git(a, "add", ".gitignore");
    writeFileSync(path.join(a, "README.md"), "changed\n");
    writeFileSync(path.join(a, "new.txt"), "new\n");
    writeFileSync(path.join(a, ".env"), "SECRET=1\n");
    const status = await ok("status", "TCK-1");
    expect(status.ready).toBe(true);
    expect(status.members[0].changes).toEqual({
      staged: 1,
      unstaged: 1,
      untracked: 1,
      conflicted: 0,
      ignored: 1,
    });
  });

  it("gives member-specific blockers for wrong, detached, missing and foreign worktrees", async () => {
    const { pathOf } = await workspace();
    git(pathOf("a"), "switch", "--quiet", "-c", "other");
    git(pathOf("b"), "switch", "--quiet", "--detach");
    let status = await partial("status", "TCK-1");
    expect(status.ready).toBe(false);
    expect(
      status.members.map((member: { blockers: { code: string }[] }) =>
        member.blockers.map((b) => b.code)
      )
    ).toEqual([["wrong-branch"], ["detached"]]);
    expect(status.members[0].branch).toBe("other");
    const detachedHead = git(pathOf("b"), "rev-parse", "HEAD").slice(0, 12);
    expect(status.members[1].blockers[0].message).toBe(
      `b isn't on a branch (detached at ${detachedHead}). Save any commits with git -C ${pathOf("b")} branch <name> first, then run git -C ${pathOf("b")} switch feat/TCK-1.`
    );
    rmSync(pathOf("a"), { recursive: true, force: true });
    rmSync(pathOf("b"), { recursive: true, force: true });
    git(path.dirname(pathOf("b")), "init", "--quiet", "b");
    status = await partial("status", "TCK-1");
    expect(status.members.map((member: { worktree: string }) => member.worktree)).toEqual([
      "missing",
      "foreign",
    ]);
  });

  it("counts commits on the branch and reports a lock that removal would refuse", async () => {
    const { home, pathOf } = await workspace();
    writeFileSync(path.join(pathOf("a"), "work.txt"), "work\n");
    git(pathOf("a"), "add", "work.txt");
    git(pathOf("a"), "commit", "--quiet", "-m", "one");
    git(pathOf("a"), "commit", "--quiet", "--allow-empty", "-m", "two");
    git(storeOf(home, "b"), "worktree", "lock", pathOf("b"));
    const status = await partial("status", "TCK-1");
    expect(status.ready).toBe(false);
    expect(status.members.map((m: { commits: number }) => m.commits)).toEqual([2, 0]);
    expect(status.members[1].blockers).toEqual([
      {
        code: "locked",
        message: `${pathOf("b")} is locked. Run git worktree unlock ${pathOf("b")} first.`,
      },
    ]);
  });

  it("never contacts the remote or writes state", async () => {
    const { home, a, b } = await workspace();
    rmSync(a.bare, { recursive: true, force: true });
    rmSync(b.bare, { recursive: true, force: true });
    const before = snapshot(path.join(home, "workspaces"));
    expect((await ok("status", "TCK-1")).ready).toBe(true);
    preserved(before);
  });

  it("lists recorded workspaces and reports unknown tickets", async () => {
    const { created } = await workspace();
    expect(await ok("list")).toEqual({
      workspaces: [
        {
          ticket: "TCK-1",
          state: "recorded",
          path: created.path,
          branch: "feat/TCK-1",
          createdAt: expect.any(String),
          members: [
            { id: "a", state: "active", base: "main" },
            { id: "b", state: "active", base: "main" },
          ],
        },
      ],
    });
    expect(await fail("status", "NOPE")).toMatchObject({ reason: "workspace-missing" });
  });
});

import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  createTempDir,
  existsSync,
  git,
  ok,
  partial,
  path,
  pauseRemoval,
  preserved,
  readFileSync,
  readJson,
  snapshot,
  start,
  storeOf,
  wrapGit,
} from "./helpers.ts";
import { manager, workspace } from "./removal.ts";

describe("remove", () => {
  it("removes clean worktrees, the folder and the record, deleting branches merged into the fetched base", async () => {
    const w = await workspace();
    w.commit("a");
    w.merge("a");
    const removed = await ok("remove", "TCK-1");
    expect(removed).toMatchObject({ status: "removed", manifest: "deleted", leftovers: [] });
    expect(
      removed.members.map(
        (m: { worktree: string; branch: { outcome: string; reason?: string } }) => [
          m.worktree,
          m.branch.outcome,
          m.branch.reason,
        ]
      )
    ).toEqual([
      ["removed", "deleted", "merged"],
      ["removed", "deleted", "merged"],
    ]);
    expect(existsSync(w.created.path)).toBe(false);
    expect(existsSync(w.manifestFile)).toBe(false);
    expect([w.branchOf("a"), w.branchOf("b")]).toEqual([null, null]);
  });

  it("needs --force for a modified AGENTS.md and never deletes unrecognized folder contents", async () => {
    const w = await workspace();
    const agents = path.join(w.created.path, "AGENTS.md");
    writeFileSync(agents, `${readFileSync(agents, "utf8")}\nmy notes\n`);
    writeFileSync(path.join(w.created.path, "notes.md"), "keep me\n");
    expect((await partial("remove", "TCK-1")).blockers).toEqual([
      expect.objectContaining({ code: "agents-modified" }),
    ]);
    const removed = await ok("remove", "TCK-1", "--force");
    expect(removed).toMatchObject({ manifest: "deleted", leftovers: ["notes.md"] });
    expect(readFileSync(path.join(w.created.path, "notes.md"), "utf8")).toBe("keep me\n");
    expect(existsSync(agents)).toBe(false);
  });

  it("previews without fetching or writing", async () => {
    const w = await workspace();
    w.commit("a");
    // Git may refresh index stat data; Outpost records and refs must not change.
    const refs = () => git(storeOf(w.home, "a"), "for-each-ref");
    const before = {
      records: snapshot(path.join(w.home, "workspaces")),
      remote: snapshot(w.remotes.a.bare),
      refs: refs(),
    };
    const preview = await ok("remove", "TCK-1", "--dry-run");
    expect(preview).toMatchObject({ status: "preview", manifest: "kept" });
    expect(
      preview.members.map((m: { worktree: string; branch: { outcome: string } }) => [
        m.worktree,
        m.branch.outcome,
      ])
    ).toEqual([
      ["would-remove", "verify-on-removal"],
      ["would-remove", "verify-on-removal"],
    ]);
    preserved(before.records);
    preserved(before.remote);
    expect(refs()).toBe(before.refs);
    expect(existsSync(w.pathOf("a"))).toBe(true);
  });

  it("binds a forced manager removal to every reviewed file, not only the listed ones", async () => {
    const w = await workspace();
    const { review, confirm } = await manager();
    const agents = path.join(w.created.path, "AGENTS.md");
    const edits: Array<() => void> = [
      // Each target is already listed when it is reviewed, so only its contents change.
      () => writeFileSync(path.join(w.pathOf("a"), "README.md"), "edits!\n"),
      () => writeFileSync(path.join(w.pathOf("b"), "notes", "second.txt"), "later\n"),
      () => writeFileSync(agents, `${readFileSync(agents, "utf8")}more notes\n`),
    ];
    writeFileSync(path.join(w.pathOf("a"), "README.md"), "edited\n");
    mkdirSync(path.join(w.pathOf("b"), "notes"));
    writeFileSync(path.join(w.pathOf("b"), "notes", "first.txt"), "draft\n");
    writeFileSync(agents, `${readFileSync(agents, "utf8")}my notes\n`);
    for (const edit of edits) {
      const reviewed = await review();
      expect(reviewed.blockers.map((b: { code: string }) => b.code)).toEqual([]);
      edit();
      const before = snapshot(w.created.path);
      const refused = await confirm(reviewed.fingerprint);
      expect(refused.error.reason).toBe("workspace-changed");
      preserved(before);
    }
    expect(readJson(w.manifestFile).members).toHaveLength(2);
    const reviewed = await review();
    const removed = await confirm(reviewed.fingerprint);
    expect(removed.data).toMatchObject({ status: "removed", manifest: "deleted" });
    expect(existsSync(w.created.path)).toBe(false);
  });

  it("stops a forced manager removal when a later checkout changes after the first is removed", async () => {
    const w = await workspace();
    const { review, confirm } = await manager();
    writeFileSync(path.join(w.pathOf("b"), "draft.txt"), "reviewed\n");
    const store = storeOf(w.home, "a");
    git(store, "config", "core.hooksPath", path.join(store, "hooks"));
    writeFileSync(
      path.join(store, "hooks", "reference-transaction"),
      `#!/bin/sh
if test "$1" = committed && ! test -e ../../worktrees/TCK-1/a; then
  echo late > ../../worktrees/TCK-1/b/draft.txt
fi
`,
      { mode: 0o755 }
    );
    const result = (await confirm((await review()).fingerprint)).data;
    expect(result).toMatchObject({
      status: "partial",
      blockers: [{ member: "b", code: "changed" }],
      members: [{ worktree: "removed" }, { worktree: "kept" }],
    });
    expect(readFileSync(path.join(w.pathOf("b"), "draft.txt"), "utf8")).toBe("late\n");
    expect(readJson(w.manifestFile).members).toEqual([
      expect.objectContaining({ id: "b", state: "active" }),
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "finishes an interrupted worktree removal but stops before deleting branches or later members",
    async () => {
      const w = await workspace();
      const tip = w.commit("a");
      const lock = path.join(w.home, ".mutation.lock");
      const gate = pauseRemoval("a");
      const { child, result } = start(["remove", "TCK-1", "--discard-branch", `a=${tip}`]);
      try {
        await gate.wait();
        child.kill("SIGINT");
        expect((await result).code).toBe(130);
        expect(existsSync(lock)).toBe(true);
      } finally {
        gate.release();
      }
      await vi.waitFor(() => expect(existsSync(lock)).toBe(false), { timeout: 5000 });
      expect(existsSync(w.pathOf("a"))).toBe(false);
      expect(w.branchOf("a")).toBe(tip);
      expect(git(w.pathOf("b"), "rev-parse", "HEAD")).toBe(w.created.members[1].baseCommit);
      expect(readJson(w.manifestFile).members).toMatchObject([{ id: "a" }, { id: "b" }]);

      const retry = await ok("remove", "TCK-1");
      expect(retry.members[0].branch).toMatchObject({ outcome: "kept", reason: "not-merged", tip });
      expect(retry.members[1].worktree).toBe("removed");
      expect(w.branchOf("a")).toBe(tip);
    }
  );

  it.skipIf(process.platform === "win32")(
    "records progress so a failed member can be retried without redoing completed ones",
    async () => {
      const w = await workspace();
      const broken = path.join(w.home, "broken");
      writeFileSync(broken, "");
      wrapGit(`test -f "${broken}" && test "$5 $6" = "remove ${w.pathOf("b")}" && exit 1`);
      const failed = await partial("remove", "TCK-1");
      expect(failed).toMatchObject({ status: "partial", manifest: "kept" });
      expect(failed.members.map((m: { worktree: string }) => m.worktree)).toEqual([
        "removed",
        "kept",
      ]);
      expect(readJson(w.manifestFile).members).toEqual([
        expect.objectContaining({ id: "b", state: "active" }),
      ]);
      expect(w.branchOf("a")).toBeNull();
      rmSync(broken);
      expect(await ok("remove", "TCK-1")).toMatchObject({ status: "removed", manifest: "deleted" });
      expect(existsSync(w.created.path)).toBe(false);
    }
  );

  it("never touches a folder that reappears after only retained branches remain", async () => {
    const w = await workspace();
    w.commit("a");
    const generated = readFileSync(path.join(w.created.path, "AGENTS.md"), "utf8");
    await ok("remove", "TCK-1", "--offline");
    expect(existsSync(w.created.path)).toBe(false);
    mkdirSync(w.created.path);
    const agents = path.join(w.created.path, "AGENTS.md");
    // Another home sharing this root generates guidance with the same marker.
    for (const text of [generated, "someone else's guidance\n"]) {
      writeFileSync(agents, text);
      const removed = await ok("remove", "TCK-1", "--force", "--offline");
      expect(removed).toMatchObject({ status: "removed", leftovers: [] });
      expect(readFileSync(agents, "utf8")).toBe(text);
    }
  });

  it("asks before dropping a moved checkout, which Git tracks with its index and submodules", async () => {
    const w = await workspace();
    const admin = git(w.pathOf("a"), "rev-parse", "--absolute-git-dir");
    const moved = `${w.pathOf("a")}-moved`;
    renameSync(w.pathOf("a"), moved);
    const blocked = await partial("remove", "TCK-1");
    expect(blocked.blockers).toEqual([expect.objectContaining({ member: "a", code: "missing" })]);
    expect(existsSync(admin)).toBe(true);
    expect((await ok("remove", "TCK-1", "--force")).status).toBe("removed");
    expect(existsSync(path.join(moved, "README.md"))).toBe(true);
  });

  it("gives a recreated ticket branch no upstream from its predecessor", async () => {
    const w = await workspace();
    git(w.pathOf("a"), "push", "--quiet", "--set-upstream", "origin", "HEAD");
    expect(git(w.pathOf("a"), "config", "branch.feat/TCK-1.merge")).toContain("feat/TCK-1");
    await ok("remove", "TCK-1");
    const again = await ok("create", "TCK-1", "--repo", "a");
    expect(() => git(path.join(again.path, "a"), "config", "branch.feat/TCK-1.merge")).toThrow();
  });

  it("finishes cleaning up after a removal stopped once its worktrees were gone", async () => {
    const w = await workspace();
    for (const id of ["a", "b"]) git(storeOf(w.home, id), "worktree", "remove", w.pathOf(id));
    expect(await ok("remove", "TCK-1")).toMatchObject({ status: "removed", manifest: "deleted" });
    expect(existsSync(w.created.path)).toBe(false);
  });

  it.runIf(process.platform === "win32")(
    "touches nothing while a program is working in a worktree, then removes it",
    async () => {
      const w = await workspace();
      const nested = path.join(w.pathOf("b"), "src", "app");
      mkdirSync(nested, { recursive: true });
      w.commit("b", "src/app/main.txt");
      w.merge("b");
      const before = snapshot(w.created.path);
      const refs = () => git(storeOf(w.home, "b"), "for-each-ref");
      const unfetched = refs();
      const folders = [w.pathOf("a"), nested];
      const programs = folders.map((cwd) =>
        spawn(process.execPath, ["-e", "console.log(); setInterval(() => {}, 1000)"], { cwd })
      );
      try {
        await Promise.all(programs.map((program) => once(program.stdout, "data")));
        for (const flags of [["--dry-run"], ["--force"]]) {
          const { status, blockers } = await partial("remove", "TCK-1", ...flags);
          expect(status).toBe("blocked");
          expect(blockers).toEqual(
            folders.map((folder, i) => ({
              member: ["a", "b"][i],
              code: "in-use",
              message: expect.stringContaining(`${folder} is open in another program`),
              overridable: false,
            }))
          );
        }
        preserved(before);
        expect(refs()).toBe(unfetched);
      } finally {
        const exits = programs.map((program) => once(program, "exit"));
        for (const program of programs) program.kill();
        await Promise.all(exits);
      }
      expect(await ok("remove", "TCK-1")).toMatchObject({ status: "removed", manifest: "deleted" });
      expect(existsSync(w.created.path)).toBe(false);
    }
  );

  it.runIf(process.platform === "win32")(
    "keeps a worktree that a program enters while an earlier one is being removed",
    async () => {
      const w = await workspace();
      const store = storeOf(w.home, "a");
      const temp = createTempDir().replaceAll("\\", "/");
      const pid = `${temp}/pid`;
      writeFileSync(
        `${temp}/program.cjs`,
        `require("node:fs").writeFileSync("${pid}", String(process.pid)); setInterval(() => {}, 1000);`
      );
      git(store, "config", "core.hooksPath", path.join(store, "hooks"));
      writeFileSync(
        path.join(store, "hooks", "reference-transaction"),
        `#!/bin/sh
if test "$1" = committed && ! test -e ../../worktrees/TCK-1/a && ! test -e "${pid}"; then
  (cd ../../worktrees/TCK-1/b && exec "${process.execPath.replaceAll("\\", "/")}" "${temp}/program.cjs") </dev/null >/dev/null 2>&1 &
  while ! test -s "${pid}"; do sleep 0.02; done
fi
`,
        { mode: 0o755 }
      );
      try {
        expect(await partial("remove", "TCK-1")).toMatchObject({
          status: "partial",
          blockers: [
            {
              member: "b",
              code: "changed",
              message: expect.stringContaining("is open in another program"),
            },
          ],
          members: [{ worktree: "removed" }, { worktree: "kept" }],
        });
        expect(git(w.pathOf("b"), "status", "--porcelain")).toBe("");
      } finally {
        if (existsSync(pid)) process.kill(Number(readFileSync(pid, "utf8")));
      }
      await vi.waitFor(async () => expect((await ok("remove", "TCK-1")).manifest).toBe("deleted"), {
        timeout: 15000,
      });
    }
  );
});

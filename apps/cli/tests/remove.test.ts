import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  createRemote,
  existsSync,
  fail,
  git,
  ok,
  partial,
  path,
  pauseGit,
  preserved,
  type Remote,
  readFileSync,
  readJson,
  snapshot,
  start,
  storeOf,
  useHome,
  wrapGit,
} from "./helpers.ts";

async function workspace() {
  const ticket = "TCK-1";
  const home = useHome();
  const remotes: Record<string, Remote> = { a: createRemote("a"), b: createRemote("b") };
  for (const remote of Object.values(remotes)) await ok("repo", "add", remote.url);
  const created = await ok("create", ticket, "--repo", "a", "--repo", "b");
  const pathOf = (id: string) => path.join(created.path, id);
  const commit = (id: string, file = "work.txt") => {
    writeFileSync(path.join(pathOf(id), file), `${id} ${file}\n`);
    git(pathOf(id), "add", file);
    git(
      pathOf(id),
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@e.invalid",
      "commit",
      "--quiet",
      "-m",
      file
    );
    return git(pathOf(id), "rev-parse", "HEAD");
  };
  /** Simulates the pull request merging: the remote's main gains the ticket commits. */
  const merge = (id: string) => {
    git(pathOf(id), "push", "--quiet", remotes[id].bare, `HEAD:refs/heads/main`);
  };
  const branchOf = (id: string) => {
    try {
      return git(
        storeOf(home, id),
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/feat/${ticket}`
      );
    } catch {
      return null;
    }
  };
  return {
    home,
    remotes,
    created,
    pathOf,
    commit,
    merge,
    branchOf,
    manifestFile: path.join(home, "workspaces", `${ticket}.json`),
  };
}

/** Removes as the manager does: review with a dry run, then confirm what was reviewed. */
async function manager(ticket = "TCK-1") {
  const record = readJson(path.join(process.env.OUTPOST_HOME as string, ".daemon", "daemon.json"));
  const origin = `http://127.0.0.1:${record.port}`;
  const post = async (operation: string, body: unknown, bearer?: string) =>
    (
      await fetch(`${origin}/api/v1/${operation}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        },
        body: JSON.stringify(body),
      })
    ).json();
  const link = (await start(["ui", "--print"]).result).stdout.split("\n")[0];
  const { bearer } = (await post("pair", { proof: new URL(link).hash.slice(6) })).data;
  const flags = { ticket, force: true, offline: false, discard: {} };
  return {
    review: async () => (await post("remove", { input: { ...flags, dryRun: true } }, bearer)).data,
    confirm: (expect: string) =>
      post("remove", { input: { ...flags, dryRun: false, expect } }, bearer),
  };
}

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
    "finishes an interrupted worktree removal but stops before deleting branches or later members",
    async () => {
      const w = await workspace();
      const tip = w.commit("a");
      const lock = path.join(w.home, ".mutation.lock");
      const gate = pauseGit("a", "remove");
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
});

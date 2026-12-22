import { describe, expect, it, vi } from "vitest";
import {
  createRemote,
  git,
  ok,
  path,
  start,
  storeOf,
  useHome,
  version,
  writeFileSync,
} from "./helpers.ts";

async function text(...args: string[]) {
  const { code, stdout, stderr } = await start(args).result;
  return { code, out: stdout.trimEnd(), err: stderr.trimEnd() };
}

describe("text output", () => {
  it("names real branches and prints the exact next command for a kept branch", async () => {
    const home = useHome();
    const a = createRemote("a");
    await ok("repo", "add", a.url);
    await ok("repo", "add", createRemote("b").url);
    const created = await text("create", "T-1", "--repo", "a", "--repo", "b");
    const root = path.join(home, "worktrees", "T-1");
    expect(created.out).toBe(`Created T-1 on feat/T-1 in ${root}\n  a  from main\n  b  from main`);

    const worktree = path.join(root, "a");
    writeFileSync(path.join(worktree, "work.txt"), "work\n");
    git(worktree, "add", "work.txt");
    git(worktree, "commit", "--quiet", "-m", "work");
    writeFileSync(path.join(worktree, "notes.txt"), "notes\n");
    expect((await text("status", "T-1")).out).toBe(
      `T-1  feat/T-1  ${root}\n  a  from main  1 commit  1 untracked\n  b  from main`
    );
    const blocked = await text("remove", "T-1");
    expect(blocked.code).toBe(1);
    expect(blocked.out).toBe(
      [
        "Can't remove T-1:",
        "  a  1 untracked file",
        "--force deletes these files, any ignored files (.env, build output, nested repositories) and commits made only in submodules. Only with the user's approval:",
        "  outpost remove T-1 --force",
      ].join("\n")
    );

    const tip = git(worktree, "rev-parse", "HEAD");
    const removed = await text("remove", "T-1", "--force");
    expect(removed.code).toBe(0);
    expect(removed.out).toBe(
      [
        "Removed the worktrees of T-1.",
        "Deleted feat/T-1 in b: merged.",
        "Kept feat/T-1 in a: not merged into main.",
        "After it's merged, run outpost remove T-1 again. To delete it now:",
        `  outpost remove T-1 --discard-branch a=${tip}`,
      ].join("\n")
    );
    const status = await text("status", "T-1");
    expect(status.out).toBe(
      [
        `T-1  feat/T-1  ${root}`,
        "  a  branch kept  1 commit",
        "After it's merged, run outpost remove T-1 again. To delete it now:",
        `  outpost remove T-1 --discard-branch a=${tip}`,
      ].join("\n")
    );
    expect((await text("list")).out).toBe(`T-1  feat/T-1  a (branch kept)  ${root}`);
    expect((await text("remove", "T-1", "--discard-branch", `a=${tip}`)).out).toBe(
      `Removed T-1 (${root}).\nDeleted feat/T-1 in a: as approved.`
    );
    expect(git(storeOf(home, "a"), "branch", "--list")).toBe("");
  });

  it("shell-quotes tickets with spaces or metacharacters in suggested commands", async () => {
    const home = useHome();
    await ok("repo", "add", createRemote("a").url);
    const ticket = "TCK 1; rm";
    const created = await ok("create", ticket, "--repo", "a", "--branch", "feat/tck-1");
    const worktree = path.join(created.path, "a");
    writeFileSync(path.join(worktree, "work.txt"), "work\n");
    git(worktree, "add", "work.txt");
    git(worktree, "commit", "--quiet", "-m", "work");
    writeFileSync(path.join(worktree, "notes.txt"), "notes\n");
    const blocked = await text("remove", ticket);
    expect(blocked.code).toBe(1);
    expect(blocked.out).toContain(`  outpost remove '${ticket}' --force`);
    const tip = git(worktree, "rev-parse", "HEAD");
    const removed = await text("remove", ticket, "--force");
    expect(removed.code).toBe(0);
    expect(removed.out).toContain(
      `After it's merged, run outpost remove '${ticket}' again. To delete it now:`
    );
    expect(removed.out).toContain(`  outpost remove '${ticket}' --discard-branch a=${tip}`);
    const status = await text("status", ticket);
    expect(status.out).toContain(
      `After it's merged, run outpost remove '${ticket}' again. To delete it now:`
    );
    expect(status.out).toContain(`  outpost remove '${ticket}' --discard-branch a=${tip}`);
    expect(git(storeOf(home, "a"), "rev-parse", "refs/heads/feat/tck-1")).toBe(tip);
  });

  it("fills the real command into usage errors and groups help", async () => {
    useHome();
    const help = await text("help");
    expect(help.out).toContain("\nWorkspaces\n  create ");
    expect(help.out).toContain("\nRepositories\n  repo add ");
    expect(help.out).toMatch(/\n {2}config set {8}Change a setting/);
    expect(help.out).not.toMatch(/\.\n/);
    const detail = await text("help", "remove");
    expect(detail.out).toMatch(/\n\n {2}--force +Delete uncommitted/);
    expect(await text("create", "T-1", "--bogus")).toMatchObject({
      code: 1,
      err: "Unknown option --bogus.\nRun outpost help create.",
    });
    expect((await text("create")).err).toMatch(
      /^Missing <ticket>\.\nUsage: outpost create <ticket> \[/
    );
    expect((await text("update", "now")).err).toBe(
      "Unknown command: update.\nRun outpost help to list commands."
    );
    expect((await text("repo", "nope")).err).toBe(
      "Unknown command: repo nope.\nRun outpost help to list commands."
    );
    expect((await text("daemon", "stop")).out).toBe("Outpost was not running.");
  });

  it("prints a private link only when asked", async () => {
    useHome();
    const printed = await text("ui", "--print");
    const [url, note] = printed.out.split("\n");
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#pair=[a-f0-9]{64}$/);
    expect(note).toBe("Open this private link within 5 minutes. It works once.");
    expect((await text("daemon", "status")).out).toMatch(
      /^Outpost is running on 127\.0\.0\.1:\d+\.$/
    );
    expect((await text("daemon", "stop")).out).toBe("Stopped Outpost.");
  });

  it("never falls back to printing a private link outside a terminal", async () => {
    vi.stubGlobal("OUTPOST_VERSION", version);
    try {
      const { ui } = await import("../src/client/connect.ts");
      const url = `http://127.0.0.1:12345/#pair=${"a".repeat(64)}`;
      const deps = { link: async () => url, open: async () => false };
      let caught: unknown;
      try {
        await ui(false, { ...deps, isTTY: false });
      } catch (error) {
        caught = error;
      }
      expect(caught).toMatchObject({
        reason: "operation-failed",
        message: "Couldn't open a browser.",
        action: "Run outpost ui in your own terminal.",
      });
      expect(JSON.stringify(caught)).not.toContain(url);
      await expect(ui(false, { ...deps, isTTY: true })).resolves.toBe(
        `Couldn't open a browser. Open this private link within 5 minutes; it works once:\n${url}`
      );
      await expect(ui(true, { ...deps, isTTY: false })).resolves.toBe(
        `${url}\nOpen this private link within 5 minutes. It works once.`
      );
      await expect(
        ui(false, { link: async () => url, open: async () => true, isTTY: false })
      ).resolves.toBe("Opened the manager in your browser.");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

import { execFileSync } from "node:child_process";
import { expect } from "vitest";
import {
  createManagedRepoFixture,
  createTempDir,
  ok,
  path,
  readFileSync,
  readRegistry,
  writeFileSync,
} from "./helpers.ts";

export function git(args: string[], input?: string) {
  return execFileSync(
    "git",
    [
      ...(process.platform === "win32" ? ["-c", "core.longpaths=true"] : []),
      "-c",
      "user.name=Outpost Base Test",
      "-c",
      "user.email=base@example.invalid",
      ...args,
    ],
    { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], input }
  ).trim();
}
export function refs(managed: string) {
  return git(["--git-dir", managed, "for-each-ref", "--format=%(refname)%09%(objectname)"]);
}
/**
 * A managed mirror whose local default branch, cached remote branch, fresh remote
 * branch and source-only commit are four distinct SHAs, with a dirty source checkout.
 */
export async function baseFixture(defaultBranch = "main") {
  const home = createTempDir("op-b-");
  process.env.OUTPOST_HOME = home;
  await ok("init");
  const f = await createManagedRepoFixture({ defaultBranch });
  await ok("repo", "add", f.tempRepo);
  const repo = readRegistry(home).repos[0];
  const cached = git([
    "--git-dir",
    repo.managedRepoPath,
    "rev-parse",
    `refs/remotes/origin/${defaultBranch}`,
  ]);
  const tree = git(["--git-dir", repo.managedRepoPath, "rev-parse", `${cached}^{tree}`]);
  const local = git(
    ["--git-dir", repo.managedRepoPath, "commit-tree", tree, "-p", cached],
    "managed only\n"
  );
  git(["--git-dir", repo.managedRepoPath, "update-ref", `refs/heads/${defaultBranch}`, local]);
  writeFileSync(path.join(f.tempRepo, "remote-next.txt"), "fresh remote commit\n");
  git(["-C", f.tempRepo, "add", "."]);
  git(["-C", f.tempRepo, "commit", "-m", "remote next"]);
  git(["-C", f.tempRepo, "push", "origin", defaultBranch]);
  const fresh = git(["-C", f.tempRepo, "rev-parse", "HEAD"]);
  writeFileSync(path.join(f.tempRepo, "source-only.txt"), "source only\n");
  git(["-C", f.tempRepo, "add", "."]);
  git(["-C", f.tempRepo, "commit", "-m", "source only"]);
  const sourceOnly = git(["-C", f.tempRepo, "rev-parse", "HEAD"]);
  writeFileSync(path.join(f.tempRepo, "dirty.txt"), "leave this source edit\n");
  return { home, f, repo, cached, local, fresh, sourceOnly, defaultBranch };
}
export function baseArgs(f: BaseFixture, ticket: string, source?: string, base?: string) {
  return [
    "--ticket",
    ticket,
    "--type",
    "feat",
    "--repo",
    f.repo.id,
    ...(source ? ["--base-source", source] : []),
    ...(base ? ["--base", base] : []),
  ];
}
export function checkSource(f: BaseFixture) {
  expect(git(["-C", f.f.tempRepo, "rev-parse", "HEAD"])).toBe(f.sourceOnly);
  expect(readFileSync(path.join(f.f.tempRepo, "dirty.txt"), "utf8")).toBe(
    "leave this source edit\n"
  );
  expect(
    git(["--git-dir", f.repo.managedRepoPath, "rev-parse", `refs/heads/${f.defaultBranch}`])
  ).toBe(f.local);
}
export type BaseFixture = Awaited<ReturnType<typeof baseFixture>>;

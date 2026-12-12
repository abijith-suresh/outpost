import { execFileSync } from "node:child_process";
import { createTempDir, ok, path, writeFileSync } from "./helpers.ts";

/** Fixture Git with tracing disabled so tests may trace only Outpost's own Git calls. */
export function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    [
      "-c",
      "core.longpaths=true",
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-C",
      cwd,
      ...args,
    ],
    { env: { ...process.env, GIT_TRACE: "" }, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }
  ).trim();
}

/** An initialized home with one registered (borrowed) local clone holding one commit. */
export async function registeredFixture() {
  const home = createTempDir("outpost-local-home-");
  const source = createTempDir("outpost-local-src-");
  process.env.OUTPOST_HOME = home;
  await ok("init");
  git(source, "init", "-b", "main");
  git(source, "config", "core.autocrlf", "false");
  writeFileSync(path.join(source, "README"), "source-only commit\n");
  git(source, "add", ".");
  git(source, "commit", "-m", "local-only");
  const sha = git(source, "rev-parse", "HEAD");
  const repo = (await ok("repo", "register", source, "--name", "app")).repository;
  return { home, source, sha, repo };
}

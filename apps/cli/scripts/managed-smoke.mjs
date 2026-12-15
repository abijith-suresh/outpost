import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Installed-artifact acceptance for the agent loop, using only disposable local
// remotes: register, create from the latest base, inspect, refuse unsafe
// removal, then remove with merged and explicitly approved branch disposal.
export function verifyManagedWorkflow({ runInstalled, validateInstalled, smokeRoot }) {
  const fixture = join(smokeRoot, "managed café");
  const home = join(fixture, "home");
  mkdirSync(fixture, { recursive: true });
  const git = (cwd, ...args) =>
    execFileSync(
      "git",
      process.platform === "win32" ? ["-c", "core.longpaths=true", ...args] : args,
      {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_AUTHOR_NAME: "Outpost Smoke",
          GIT_AUTHOR_EMAIL: "outpost@example.invalid",
          GIT_COMMITTER_NAME: "Outpost Smoke",
          GIT_COMMITTER_EMAIL: "outpost@example.invalid",
        },
      }
    ).trim();
  const commit = (cwd, file, content) => {
    writeFileSync(join(cwd, file), content);
    git(cwd, "add", file);
    git(cwd, "commit", "--quiet", "-m", file);
    return git(cwd, "rev-parse", "HEAD");
  };
  const remote = (name) => {
    const bare = join(fixture, `${name}.git`);
    const work = join(fixture, name);
    git(fixture, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    git(fixture, "clone", "--quiet", bare, work);
    git(work, "checkout", "--quiet", "-B", "main");
    commit(work, "README.md", `${name}\n`);
    git(work, "push", "--quiet", "origin", "main");
    return { bare, work, url: pathToFileURL(bare).href };
  };
  const env = { OUTPOST_HOME: home };
  const invoke = (args) => {
    const result = runInstalled([...args, "--json"], env);
    const output = JSON.parse(result.stdout || result.stderr);
    validateInstalled(output.command, output);
    return { status: result.status, output };
  };
  const call = (...args) => {
    const { status, output } = invoke(args);
    assert.equal(status, 0, `${args.join(" ")}\n${JSON.stringify(output)}`);
    return output.data;
  };
  const refuse = (...args) => {
    const { status, output } = invoke(args);
    assert.equal(status, 1, `${args.join(" ")}\n${JSON.stringify(output)}`);
    return output.error ?? output.data;
  };

  const pricing = remote("pricing-service");
  const user = remote("user-service");
  const audit = remote("audit-service");

  try {
    // Registration by URL and by existing clone path; no clone or fetch happens.
    call("repo", "add", pricing.url);
    call("repo", "add", user.work, "--id", "user-service");
    call("repo", "add", audit.url);
    assert.equal(refuse("repo", "add", user.url, "--id", "other").reason, "repo-exists");
    assert.equal(existsSync(join(home, "repos", "pricing-service.git")), false);
    assert.equal(existsSync(join(home, ".ui", "state.json")), true);
    const warmState = JSON.parse(readFileSync(join(home, ".ui", "state.json"), "utf8"));

    // Dry run neither fetches nor writes; real create fetches the latest base.
    const preview = call(
      "create",
      "TCK-1234",
      "--repo",
      "pricing-service",
      "--repo",
      "user-service",
      "--dry-run"
    );
    assert.equal(existsSync(preview.path), false);
    assert.equal(existsSync(join(home, "repos", "pricing-service.git")), false);
    const latest = commit(pricing.work, "latest.txt", "latest\n");
    git(pricing.work, "push", "--quiet", "origin", "main");
    const created = call(
      "create",
      "TCK-1234",
      "--repo",
      "pricing-service",
      "--repo",
      "user-service"
    );
    const member = (id) => created.members.find((entry) => entry.id === id);
    assert.equal(member("pricing-service").baseCommit, latest);
    assert.ok(existsSync(join(created.path, "AGENTS.md")));
    assert.equal(
      git(member("user-service").path, "rev-parse", "--abbrev-ref", "HEAD"),
      "feat/TCK-1234"
    );
    assert.equal(
      refuse("create", "TCK-1234", "--repo", "pricing-service").reason,
      "workspace-exists"
    );
    assert.equal(call("status", "TCK-1234").ready, true);
    assert.deepEqual(
      call("list").workspaces.map((workspace) => workspace.ticket),
      ["TCK-1234"]
    );

    // Offline uses cached refs only and fails clearly on a cache miss.
    assert.equal(
      refuse("create", "TCK-9", "--repo", "audit-service", "--offline").reason,
      "base-missing"
    );
    assert.equal(existsSync(join(created.path, "..", "TCK-9")), false);

    // Untracked work blocks removal until --force; nothing is deleted meanwhile.
    const pricingPath = member("pricing-service").path;
    writeFileSync(join(pricingPath, "notes.txt"), "keep me\n");
    const blocked = refuse("remove", "TCK-1234");
    assert.equal(blocked.status, "blocked");
    assert.ok(existsSync(join(pricingPath, "notes.txt")));

    // Merged into the freshly fetched base: deleted. Unmerged: kept until approved.
    const userPath = member("user-service").path;
    commit(userPath, "feature.txt", "merged\n");
    git(userPath, "push", "--quiet", user.url, "HEAD:main");
    const unmerged = commit(pricingPath, "draft.txt", "unmerged\n");
    const removed = call("remove", "TCK-1234", "--force");
    const outcome = (id) => removed.members.find((entry) => entry.id === id).branch.outcome;
    assert.equal(outcome("user-service"), "deleted");
    assert.equal(outcome("pricing-service"), "kept");
    assert.equal(existsSync(pricingPath), false);
    const store = join(home, "repos", "pricing-service.git");
    assert.equal(git(store, "rev-parse", "refs/heads/feat/TCK-1234"), unmerged);
    const finished = call("remove", "TCK-1234", "--discard-branch", `pricing-service=${unmerged}`);
    assert.equal(finished.manifest, "deleted");
    assert.equal(existsSync(join(home, "workspaces", "TCK-1234.json")), false);

    // Settings apply to future workspaces only.
    const futureRoot = join(fixture, "future workspaces");
    mkdirSync(futureRoot);
    call("config", "set", "worktreesRoot", futureRoot);
    const next = call("create", "TCK-2", "--repo", "pricing-service", "--type", "fix", "--offline");
    assert.equal(next.branch, "fix/TCK-2");
    assert.equal(next.path, join(realpathSync.native(futureRoot), "TCK-2"));
    assert.ok(readFileSync(join(next.path, "AGENTS.md"), "utf8").includes("TCK-2"));

    // Warm parity against OUTPOST_NO_DAEMON=1 and shared CLI/UI daemon identity.
    const warmList = runInstalled(["list", "--json"], env);
    const coldList = runInstalled(["list", "--json"], { ...env, OUTPOST_NO_DAEMON: "1" });
    assert.equal(warmList.status, 0);
    assert.equal(coldList.status, 0);
    assert.equal(warmList.stdout, coldList.stdout);
    assert.equal(warmList.stderr, coldList.stderr);
    const uiReconnect = runInstalled(["ui"], env);
    assert.equal(uiReconnect.status, 0, uiReconnect.stderr);
    const linkMatch = /http:\/\/127\.0\.0\.1:(\d+)\/#pair=[0-9a-f]{64}/.exec(uiReconnect.stdout);
    assert.ok(linkMatch, uiReconnect.stdout);
    assert.equal(Number(linkMatch[1]), warmState.port);
    const currentState = JSON.parse(readFileSync(join(home, ".ui", "state.json"), "utf8"));
    assert.equal(currentState.instance, warmState.instance);
  } finally {
    const stopped = runInstalled(["ui", "stop"], env);
    assert.equal(stopped.status, 0, stopped.stderr);
  }
}

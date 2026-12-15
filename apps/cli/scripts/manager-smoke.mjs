import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, expect } from "@playwright/test";

export class ManagerFixtureCleanupError extends Error {
  constructor(cause) {
    super("Owned manager or browser cleanup was not confirmed; preserve the smoke fixture.", {
      cause,
    });
  }
}

async function withinCleanupDeadline(promise) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Owned manager did not close within 5 seconds")),
          5000
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Fixed categories only: child diagnostics can contain paths, URLs or credentials. */
export function managerStartupDiagnostic(stderr, code, signal) {
  const category = /\bERR_ACCESS_DENIED\b/.test(stderr)
    ? "access-denied"
    : /\b(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND)\b/.test(stderr)
      ? "module-not-found"
      : /did not become ready/.test(stderr)
        ? "ui-not-ready"
        : /\(child exit \d+\)/.test(stderr)
          ? `ui-child-exit-${/\(child exit (\d+)\)/.exec(stderr)?.[1]}`
          : /is busy|not responding|still starting|is unavailable/.test(stderr)
            ? "ui-refused"
            : stderr
              ? "unclassified"
              : "empty";
  return {
    category,
    exitCode: Number.isSafeInteger(code) ? code : null,
    signal: ["SIGINT", "SIGTERM", "SIGKILL", "SIGABRT"].includes(signal)
      ? signal
      : signal
        ? "other"
        : null,
  };
}

function managerFixtureRoots(installedPackage, smokeRoot) {
  const roots = [dirname(dirname(installedPackage)), smokeRoot];
  const canonical = roots.map((root) => {
    const before = statSync(root, { bigint: true });
    const real = realpathSync.native(root);
    const after = statSync(real, { bigint: true });
    const confirmed = statSync(root, { bigint: true });
    assert(before.isDirectory() && after.isDirectory() && confirmed.isDirectory());
    assert.equal(before.dev, after.dev);
    assert.equal(before.ino, after.ino);
    assert.equal(before.dev, confirmed.dev);
    assert.equal(before.ino, confirmed.ino);
    return real;
  });
  return { roots, canonical };
}

/** Actual installed launcher, native .cmd through PowerShell on Windows. */
export async function verifyManagerWorkflow({
  launcher,
  runInstalled,
  smokeRoot,
  installedPackage,
}) {
  // Use the same verified spelling the manager will pin. The home starts empty: the
  // manager reads missing metadata as defaults and the first action writes it.
  smokeRoot = managerFixtureRoots(installedPackage, smokeRoot).canonical[1];
  const home = join(smokeRoot, "manager home Ω");
  mkdirSync(home);
  const expectedFutureRoot = join(realpathSync.native(home), "future worktrees");
  const git = (cwd, ...args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, "Synthetic local Git failed");
    return result.stdout.trim();
  };
  /** A disposable bare remote with one commit on main, registered by its file:// URL. */
  const remote = (name) => {
    const bare = join(smokeRoot, `${name}.git`);
    const work = join(smokeRoot, `${name}-work`);
    git(smokeRoot, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    git(smokeRoot, "init", "--quiet", "--initial-branch=main", work);
    writeFileSync(join(work, "README.md"), `# ${name}\n`);
    git(work, "add", "README.md");
    git(
      work,
      "-c",
      "user.name=Outpost fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "initial"
    );
    git(work, "push", "--quiet", bare, "HEAD:refs/heads/main");
    return { url: pathToFileURL(bare).href, head: git(work, "rev-parse", "HEAD") };
  };
  const primary = remote("ms");
  const secondary = remote("mx");
  const quoted = (value) => `"${value.replaceAll("\\", "/")}"`;
  const { roots, canonical } = managerFixtureRoots(installedPackage, smokeRoot);
  // Native Windows evidence: the short temp spelling alone does not grant the
  // canonical home read. Both spellings identify these same owned fixture roots.
  const reads = [...new Set([...roots, ...canonical])];
  const writes = [...new Set([smokeRoot, canonical[1]])];
  // Linux's callback realpath checks ancestor /tmp. Add its test-only allowance
  // before the nested fixture: Node24's permission trie otherwise drops the parent.
  // Newer Node versions also restrict loopback listeners under --permission.
  const allowNetwork = process.allowedNodeEnvironmentFlags.has("--allow-net") ? " --allow-net" : "";
  const permissions = `--permission --allow-child-process${allowNetwork}${process.platform === "linux" ? " --allow-fs-read=/tmp" : ""} ${reads.map((root) => `--allow-fs-read=${quoted(root)}`).join(" ")} ${writes.map((root) => `--allow-fs-write=${quoted(root)}`).join(" ")}`;
  const denied = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `import fs from 'node:fs';try{fs.readFileSync(${JSON.stringify(fileURLToPath(new URL("../src/cli.ts", import.meta.url)))});process.exitCode=1;}catch(error){if(error.code!=="ERR_ACCESS_DENIED")throw error;process.stdout.write("SOURCE_DENIED");}`,
    ],
    { env: { ...process.env, NODE_OPTIONS: permissions }, encoding: "utf8", windowsHide: true }
  );
  assert.equal(denied.status, 0, denied.stderr);
  assert.equal(denied.stdout, "SOURCE_DENIED");
  const env = {
    ...process.env,
    OUTPOST_HOME: home,
    OUTPOST_SMOKE_LAUNCHER: launcher,
    NODE_OPTIONS: permissions,
  };
  /**
   * The installed launcher, native .cmd through PowerShell on Windows. `outpost ui` must exit
   * and release its output pipes promptly while the detached manager keeps running.
   */
  const runtimeFiles = () =>
    ["state.json", "launch.lock"].filter((name) => existsSync(join(home, ".ui", name)));
  /**
   * Fixed-category evidence only: never stdout, links, paths or keys. Separates a launcher
   * that never exited from one that exited while something still held its output pipes.
   */
  const launch = (phase, args) =>
    new Promise((resolve, reject) => {
      const started = performance.now();
      const child =
        process.platform === "win32"
          ? spawn(
              "powershell.exe",
              [
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                `& $env:OUTPOST_SMOKE_LAUNCHER ${args.join(" ")}; exit $LASTEXITCODE`,
              ],
              { cwd: smokeRoot, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }
            )
          : spawn(launcher, args, { cwd: smokeRoot, env, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "",
        stderr = "",
        exit = null,
        closedAt = null;
      const elapsed = () => Math.round(performance.now() - started);
      const evidence = () => ({
        phase,
        exited: exit !== null,
        exitMs: exit?.at ?? null,
        ...managerStartupDiagnostic(stderr, exit?.code, exit?.signal),
        outputClosed: closedAt !== null,
        closeMs: closedAt,
        linkSeen: /#pair=[0-9a-f]{64}/.test(stdout),
        runtimeFiles: runtimeFiles(),
      });
      // Observe for a while after the deadline so the report says which half is missing.
      const deadline = setTimeout(() => {
        setTimeout(() => {
          const report = evidence();
          if (process.platform === "win32" && child.pid)
            spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
              windowsHide: true,
              timeout: 5000,
            });
          else child.kill("SIGKILL");
          reject(
            new Error(
              `Installed outpost ${args.join(" ")} did not return within 20 seconds: ${JSON.stringify(report)}`
            )
          );
        }, 10000);
      }, 20000);
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        const remaining = 65536 - Buffer.byteLength(stderr);
        if (remaining > 0) stderr += Buffer.from(chunk).subarray(0, remaining).toString("utf8");
      });
      child.once("error", () => {
        clearTimeout(deadline);
        reject(new Error(`Installed launcher could not start: ${phase}`));
      });
      child.once("exit", (code, signal) => {
        exit = { code, signal, at: elapsed() };
      });
      child.once("close", (code, signal) => {
        closedAt = elapsed();
        if (closedAt > 20000) return;
        clearTimeout(deadline);
        resolve({ code, signal, stdout, stderr, evidence: evidence() });
      });
    });
  const pairingLink = async (phase) => {
    const result = await launch(phase, ["ui"]);
    const match = /http:\/\/127\.0\.0\.1:\d+\/#pair=[0-9a-f]{64}/.exec(result.stdout);
    if (result.code !== 0 || !match)
      throw new Error(
        `Installed outpost ui did not give a link: ${JSON.stringify(result.evidence)}`
      );
    return match[0];
  };
  const stopped = async () => {
    const result = await launch("stop", ["ui", "stop"]);
    return result.code === 0 && /not running|Stopped/.test(result.stdout);
  };
  let origin = "",
    browser,
    browserBearer = "",
    originalFailure,
    workflowFailed = false;
  try {
    const first = await pairingLink("first-start");
    // A second launch reconnects to the same manager with a fresh one-time link.
    const url = await pairingLink("reconnect");
    assert.equal(new URL(url).origin, new URL(first).origin);
    assert.notEqual(url, first);
    origin = new URL(url).origin;
    const health = await fetch(origin);
    assert.equal(health.status, 200);
    assert.match(await health.text(), /Outpost/);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const pairedResponse = page.waitForResponse(
      (response) => response.url().endsWith("/api/v1/pair") && response.status() === 200
    );
    await page.goto(url);
    browserBearer = (await (await pairedResponse).json()).data.bearer;
    await page.getByRole("heading", { name: "Repositories", exact: true }).waitFor();
    assert.equal(new URL(page.url()).hash, "");
    const confirm = () => page.getByRole("button", { name: "Confirm", exact: true }).click();
    const finished = async (trigger) => {
      const response = page.waitForResponse(
        (r) => r.url().endsWith("/api/v1/operations") && r.request().method() === "POST"
      );
      await trigger();
      const result = await (await response).json();
      assert.equal(result.ok, true);
      await expect
        .poll(
          async () => {
            const response = await fetch(`${origin}/api/v1/operations/${result.data.id}`, {
              headers: {
                Origin: origin,
                "X-Outpost-Manager": "1",
                Authorization: `Bearer ${browserBearer}`,
              },
            });
            const state = await response.json();
            return state.data?.state;
          },
          { timeout: 30000 }
        )
        .toBe("succeeded");
    };
    const repositories = () =>
      JSON.parse(runInstalled(["repo", "list", "--json"], { OUTPOST_HOME: home }).stdout).data
        .repositories;
    const addRepository = async (url, tags) => {
      await page.getByRole("button", { name: "Add repository", exact: true }).click();
      await page.getByLabel("Remote URL or clone path").fill(url);
      await page.getByLabel("Tags, separated by commas (optional)").fill(tags);
      await finished(confirm);
    };

    await page.getByRole("button", { name: "Add repository", exact: true }).click();
    await confirm();
    await expect(page.getByText("Enter a remote URL or an absolute clone path.")).toBeVisible();
    await expect(page.getByLabel("Remote URL or clone path")).toBeFocused();
    await page
      .getByLabel("Remote URL or clone path")
      .fill("https://token:SECRET_TRANSPORT_MARKER@example.invalid/private.git");
    await confirm();
    await expect(page.getByText(/contains credentials/).first()).toBeVisible();
    assert.equal(
      (await page.locator("body").innerText()).includes("SECRET_TRANSPORT_MARKER"),
      false
    );
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await addRepository(primary.url, "backend, job");
    await addRepository(secondary.url, "");
    await page.getByRole("button", { name: "ms", exact: true }).waitFor();
    await page.getByRole("button", { name: "mx", exact: true }).waitFor();
    await expect(page.getByText("Tags: backend, job", { exact: true })).toBeVisible();
    await expect(page.getByText(primary.url, { exact: true })).toBeVisible();
    assert.deepEqual(
      repositories()
        .map((repo) => repo.id)
        .sort(),
      ["ms", "mx"]
    );

    const primaryActions = page.getByRole("group", { name: "Actions for ms", exact: true });
    await primaryActions.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabel("Default base branch (empty follows the remote HEAD)").fill("main");
    await page.getByLabel("Tags, separated by commas", { exact: true }).fill("backend, web");
    await finished(confirm);
    await expect(page.getByText("Tags: backend, web", { exact: true })).toBeVisible();
    const edited = repositories().find((repo) => repo.id === "ms");
    assert.equal(edited?.baseBranch, "main");
    assert.deepEqual(edited?.tags, ["backend", "web"]);
    await page.getByLabel("Filter by tags").fill("backend, web");
    await expect(page.getByRole("button", { name: "ms", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "mx", exact: true })).toHaveCount(0);
    await page.getByLabel("Filter by tags").fill("backend, missing");
    await expect(page.getByText("No repositories match these filters.")).toBeVisible();
    await page.getByLabel("Filter by tags").fill("");
    await page.getByRole("button", { name: "Group by tag", exact: true }).click();
    await expect(page.getByRole("heading", { name: "backend", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "web", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Group by tag", exact: true }).click();

    await page
      .getByRole("group", { name: "Actions for mx", exact: true })
      .getByRole("button", { name: "Unregister", exact: true })
      .click();
    await finished(confirm);
    await expect(page.getByRole("button", { name: "mx", exact: true })).toHaveCount(0);
    assert.deepEqual(
      repositories().map((repo) => repo.id),
      ["ms"]
    );

    await page.getByRole("button", { name: "Workspaces", exact: true }).click();
    await page.getByRole("button", { name: "Create workspace", exact: true }).click();
    await page.getByLabel("Ticket", { exact: true }).fill("CHECK");
    await page.getByRole("checkbox", { name: "ms", exact: true }).check();
    await finished(confirm);
    const status = runInstalled(["status", "CHECK", "--json"], { OUTPOST_HOME: home });
    assert.equal(status.status, 0, status.stderr);
    const created = JSON.parse(status.stdout).data;
    assert.equal(created.branch, "feat/CHECK");
    assert.equal(created.members[0].head, primary.head);
    await page.getByText(/feat\/CHECK · ms \(active\)/).waitFor();
    await page.getByRole("button", { name: "Details", exact: true }).click();
    await finished(() => page.getByRole("button", { name: "Check status", exact: true }).click());
    await expect(page.getByText(/Status: ready/)).toBeVisible();
    await expect(
      page.getByText(
        "ms (active): worktree present, feat/CHECK · 0 staged, 0 unstaged, 0 untracked, 0 conflicts",
        { exact: true }
      )
    ).toBeVisible();

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Open settings editor", exact: true }).click();
    await page.getByLabel("Absolute path", { exact: true }).fill(join(home, "future worktrees"));
    await finished(() => page.getByRole("button", { name: "Save root", exact: true }).click());
    await page
      .getByLabel("Plaintext guidance", { exact: true })
      .fill("Future-only fixture guidance Ω");
    await finished(() => page.getByRole("button", { name: "Save guidance", exact: true }).click());
    const stored = JSON.parse(
      runInstalled(["config", "show", "--json"], { OUTPOST_HOME: home }).stdout
    ).data;
    assert.equal(stored.extraInstructions, "Future-only fixture guidance Ω");
    assert.equal(stored.worktreesRoot, expectedFutureRoot);
    assert.equal(
      JSON.parse(runInstalled(["status", "CHECK", "--json"], { OUTPOST_HOME: home }).stdout).data
        .path,
      created.path
    );
    const storage = await page.evaluate(() => ({
      local: localStorage.length,
      session: sessionStorage.length,
      cookies: document.cookie,
    }));
    assert.deepEqual(storage, { local: 0, session: 0, cookies: "" });
    assert.deepEqual(errors, []);
    await page.getByRole("button", { name: "Stop manager", exact: true }).click();
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await withinCleanupDeadline(
      (async () => {
        while (
          await fetch(origin).then(
            () => true,
            () => false
          )
        )
          await new Promise((resolve) => setTimeout(resolve, 100));
      })()
    );
    const after = await launch("stop-after-browser", ["ui", "stop"]);
    assert.equal(after.code, 0);
    assert.match(after.stdout, /not running/);
    assert.equal(after.stderr.includes("SECRET_TRANSPORT_MARKER"), false);
    console.log(
      "Installed outpost ui returned promptly with a private link, reconnected with a fresh link, and its detached manager paired, added, edited and unregistered file:// remotes, created and checked a workspace, changed future settings coherently with the CLI, kept credentials and sessions out of the page and browser storage and stopped through bundled browser assets."
    );
  } catch (error) {
    originalFailure = error;
    workflowFailed = true;
  }
  let cleanupFailure;
  try {
    // Always confirm: a failed launch may still have started the detached manager.
    if (!(await stopped())) throw new Error("outpost ui stop did not confirm");
  } catch (error) {
    cleanupFailure = error;
  }
  let browserCloseFailure;
  try {
    await browser?.close();
  } catch (error) {
    browserCloseFailure = error;
  }
  const unconfirmed = cleanupFailure ?? browserCloseFailure;
  if (unconfirmed) throw new ManagerFixtureCleanupError(originalFailure ?? unconfirmed);
  if (workflowFailed) throw originalFailure;
}

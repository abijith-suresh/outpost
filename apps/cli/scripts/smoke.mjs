import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { runNpm } from "../../../scripts/npm-command.mjs";

const [flag, provided, ...extra] = process.argv.slice(2);
assert(
  !flag ||
    (flag === "--with-tests" && provided === undefined) ||
    (flag === "--tarball" && provided && isAbsolute(provided) && !extra.length),
  "Expected --with-tests or --tarball /absolute/path.tgz"
);
const root = mkdtempSync(join(tmpdir(), "outpost smoke "));
const prefix = join(root, "global");
const home = join(root, "home");
const options = {
  cwd: root,
  encoding: "utf8",
  env: { ...process.env, OUTPOST_HOME: home },
  timeout: 60000,
};
function cli(...args) {
  if (process.platform !== "win32")
    return execFileSync(join(prefix, "bin", "outpost"), args, options).trim();
  // PowerShell literals keep spaces, Unicode and punctuation intact through the .cmd shim.
  const invocation = [join(prefix, "outpost.cmd"), ...args]
    .map((value) => `'${value.replaceAll("'", "''")}'`)
    .join(" ");
  const script = `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n& ${invocation}\nexit $LASTEXITCODE`;
  return execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    options
  ).trim();
}
function data(...args) {
  return JSON.parse(cli(...args, "--json")).data;
}

function pack() {
  // The CLI test runner builds first. Pack the same files it just exercised.
  runNpm(flag === "--with-tests" ? ["test"] : ["run", "build"], { stdio: "inherit" });
  const output = runNpm(["pack", "--json", "--ignore-scripts", "--pack-destination", root], {
    encoding: "utf8",
  });
  // npm 11 returns an array. npm 12 keys entries by package name.
  const [packed] = Object.values(JSON.parse(output));
  return join(root, packed.filename);
}

function installBrowser() {
  // CI machines start without Chromium. This does nothing when it is already there.
  const playwright = fileURLToPath(import.meta.resolve("@playwright/test/cli"));
  execFileSync(process.execPath, [playwright, "install", "--only-shell", "chromium"], {
    stdio: "inherit",
  });
}

async function checkBrowser(worktree) {
  // Every Windows machine has Edge, so nothing needs downloading there.
  const browser = await chromium.launch(
    process.platform === "win32" ? { channel: "msedge" } : undefined
  );
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    // A navigation error could otherwise include the private fragment.
    await page.goto(cli("ui", "--print").split("\n")[0]).catch(() => {
      throw new Error("Could not open Outpost.");
    });
    const click = (name) => page.getByRole("button", { name, exact: true }).click();
    await click("Workspaces");
    assert.equal(new URL(page.url()).hash, "");
    // The details page checks status once it opens. Wait for that answer before changing files.
    const opened = page.waitForRequest((request) => request.url().endsWith("/api/v1/status"));
    await page.getByRole("button", { name: /^T-1/ }).click();
    assert.ok((await (await opened).response())?.ok());
    const members = page.getByRole("list", { name: "Repositories" });
    await members.getByText("from main").waitFor();
    // Status runs on its own, again when the window regains focus.
    const scratch = join(worktree, "scratch.txt");
    writeFileSync(scratch, "untracked", { flag: "wx" });
    try {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await members.getByText("1 untracked", { exact: true }).waitFor();
      // Removing from the manager starts with a dry run that lists what would be lost.
      await click("Remove");
      await page.getByRole("dialog").getByText("Untracked: scratch.txt").waitFor();
      await page.keyboard.press("Escape");
    } finally {
      rmSync(scratch);
    }
  } finally {
    await browser.close();
  }
}

try {
  process.stdout.write(`Checking the package with ${process.env.npm_config_user_agent}\n`);
  if (process.env.CI && process.platform !== "win32") installBrowser();
  runNpm(
    [
      "install",
      "--global",
      "--prefix",
      prefix,
      "--offline",
      "--cache",
      join(root, "empty-cache"),
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      provided ?? pack(),
    ],
    options
  );
  const modules = runNpm(["root", "--global", "--prefix", prefix], options).trim();
  const installed = join(modules, "@abijith-suresh", "outpost");
  const manifest = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
  assert.equal(cli("--version"), manifest.version);
  assert.equal(manifest.dependencies, undefined);
  for (const file of [
    "skills/outpost/SKILL.md",
    "skills/outpost/references/commands.md",
    "dist/THIRD-PARTY-LICENSES.txt",
  ])
    assert.ok(readFileSync(join(installed, file), "utf8").length);
  const repo = join(root, "service");
  execFileSync("git", ["init", "--quiet", "--initial-branch=main", repo], options);
  execFileSync(
    "git",
    [
      "-C",
      repo,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "seed",
    ],
    options
  );
  assert.equal(data("repo", "add", pathToFileURL(repo).href).repository.id, "service");
  const [member] = data("create", "T-1", "--repo", "service").members;
  assert.equal(member.fetched, true);
  assert.equal(data("status", "T-1").ready, true);
  await checkBrowser(member.path);
  assert.equal(data("remove", "T-1").manifest, "deleted");
  assert.deepEqual(data("list").workspaces, []);
  process.stdout.write(
    `Installed Outpost ${manifest.version} passed CLI and browser smoke tests.\n`
  );
} finally {
  if (existsSync(join(home, ".daemon", "daemon.json"))) cli("daemon", "stop");
  rmSync(root, { recursive: true, force: true });
}

import { chmodSync, rmSync } from "node:fs";
import { PassThrough } from "node:stream";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Ajv2020 } from "ajv/dist/2020.js";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vitest";
import { GUIDANCE_PATHS } from "../src/commands/guidance.ts";
import {
  boundedSkillAgents,
  hostAgentId,
  installSkill,
  parseSkillLockSnapshot,
  SKILL_INSTALL_BASE_FLAGS,
  SKILLS_CLI_VERSION,
  sanitizeAgentIds,
  skillInstallArgs,
  skillLockEntryChanged,
  skillLockPath,
  skillRemoveArgs,
  stableStringifyLockEntry,
  UNIVERSAL_AGENT_ID,
} from "../src/commands/skill.ts";
import {
  compareVersions,
  distTag,
  inferChannel,
  isGlobalNpmInstall,
  isPlaceholderVersion,
  isValidVersion,
  newBinaryCandidates,
  PACKAGE_NAME,
  runUpdate,
  updateExitCode,
} from "../src/commands/update.ts";
import {
  assertSafeShellArguments,
  binaryInvocation,
  isSafeShellArgument,
  toolchainInvocation,
} from "../src/npm-process.ts";
import {
  isAgentEnvironment,
  parseSkillPromptAnswer,
  readPromptLine,
  SKILL_PROMPT,
  shouldPromptForSkill,
} from "../src/skill-prompt.ts";
import {
  createTempDir,
  existsSync,
  fail,
  mkdirSync,
  ok,
  partial,
  path,
  readFileSync,
  readJson,
  runCli,
  setupAfterEach,
  useHome,
  version,
  writeFileSync,
} from "./helpers.ts";

setupAfterEach();

/** Expectations derived from the actual package version, stamped or not. */
const inferredChannel = inferChannel(version);
const inferredDistTag = distTag(inferredChannel);
const newerVersion = (() => {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match ? `${Number(match[1]) + 1}.0.0` : "9.9.9";
})();

const fakeScriptLines = [
  "import fs from 'node:fs';",
  "import path from 'node:path';",
  "const kind = process.argv[2];",
  "const args = process.argv.slice(3);",
  "const record = (entry) => { if (process.env.FAKE_RECORD) fs.appendFileSync(process.env.FAKE_RECORD, JSON.stringify(entry) + '\\n'); };",
  "record({ kind, args });",
  "const homeDir = () => process.env.HOME || process.env.USERPROFILE || '';",
  "const skillDir = () => path.join(homeDir(), '.agents', 'skills', 'outpost');",
  "function bundledBody(target) {",
  "  return [",
  "    \"import fs from 'node:fs';\",",
  "    \"import path from 'node:path';\",",
  "    'const args = process.argv.slice(2);',",
  "    \"if (process.env.FAKE_RECORD) fs.appendFileSync(process.env.FAKE_RECORD, JSON.stringify({ kind: 'bundled', args }) + '\\\\n');\",",
  "    \"if (args[0] === '--version') { console.log(process.env.FAKE_BUNDLED_VERSION || '\" + target + \"'); process.exit(0); }\",",
  "    \"if (args[0] === 'skill' && args[1] === 'install') { if (process.env.FAKE_RECORD) fs.appendFileSync(process.env.FAKE_RECORD, JSON.stringify({ kind: 'bundled', args }) + '\\\\n'); const h = process.env.HOME || process.env.USERPROFILE || ''; const f = path.join(h, '.agents', 'skills', 'outpost', 'SKILL.md'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'skill'); process.exit(Number(process.env.FAKE_BUNDLED_SKILL_EXIT || 0)); }\",",
  '    "process.exit(2);",',
  "  ].join('\\n');",
  "}",
  "function writeBundled(target) {",
  "  const prefix = process.env.FAKE_PREFIX;",
  "  const body = bundledBody(target);",
  "  const pkgRoot = path.join(process.env.FAKE_NPM_ROOT, '@abijith-suresh', 'outpost');",
  "  fs.mkdirSync(path.join(pkgRoot, 'dist'), { recursive: true });",
  "  fs.writeFileSync(path.join(pkgRoot, 'package.json'), JSON.stringify({ type: 'module' }));",
  "  fs.writeFileSync(path.join(pkgRoot, 'dist', 'cli.js'), body);",
  "  if (process.platform === 'win32') {",
  "    fs.mkdirSync(prefix, { recursive: true });",
  "    fs.writeFileSync(path.join(prefix, 'outpost-bin.mjs'), body);",
  "    fs.writeFileSync(path.join(prefix, 'outpost.cmd'), '@echo off\\r\\nnode \"%~dp0outpost-bin.mjs\" %*\\r\\n');",
  "  } else {",
  "    const binDir = path.join(prefix, 'bin');",
  "    fs.mkdirSync(binDir, { recursive: true });",
  "    fs.writeFileSync(path.join(binDir, 'outpost'), '#!/usr/bin/env node\\n' + body + '\\n', { mode: 0o755 });",
  "  }",
  "}",
  "if (kind === 'npm') {",
  "  if (args[0] === 'view') { const code = Number(process.env.FAKE_NPM_VIEW_EXIT || 0); if (code) { console.error('view failed'); process.exit(code); } console.log(process.env.FAKE_NPM_VIEW || ''); process.exit(0); }",
  "  if (args[0] === 'root') { console.log(process.env.FAKE_NPM_ROOT || ''); process.exit(0); }",
  "  if (args[0] === 'install') { const target = args[2].slice(args[2].lastIndexOf('@') + 1); writeBundled(target); console.log('installed ' + target); process.exit(Number(process.env.FAKE_NPM_INSTALL_EXIT || 0)); }",
  "}",
  "if (kind === 'npx') {",
  "  const exit = Number(process.env.FAKE_NPX_EXIT || 0);",
  "  if (exit !== 0) { console.error('npx failed'); process.exit(exit); }",
  "  if (args.includes('add') && process.env.FAKE_NPX_CANCEL && process.env.FAKE_NPX_RESORT_LOCK) { const lockDir = process.env.XDG_STATE_HOME ? path.join(process.env.XDG_STATE_HOME, 'skills') : path.join(homeDir(), '.agents'); const lockPath = path.join(lockDir, '.skill-lock.json'); const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')); const sorted = JSON.stringify(lock, (_, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : v, 2); fs.writeFileSync(lockPath, sorted); }",
  "  if (args.includes('add') && !process.env.FAKE_NPX_CANCEL) { const src = args[args.indexOf('add') + 1]; fs.cpSync(src, skillDir(), { recursive: true }); const lockDir = process.env.XDG_STATE_HOME ? path.join(process.env.XDG_STATE_HOME, 'skills') : path.join(homeDir(), '.agents'); fs.mkdirSync(lockDir, { recursive: true }); const lockPath = path.join(lockDir, '.skill-lock.json'); let lock = { version: 3, skills: {} }; try { lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch {} lock.skills = lock.skills || {}; lock.skills.outpost = { ...(lock.skills.outpost || {}), updatedAt: new Date().toISOString(), source: src }; if (process.env.FAKE_NPX_LOCK_AGENTS) lock.lastSelectedAgents = JSON.parse(process.env.FAKE_NPX_LOCK_AGENTS); fs.writeFileSync(lockPath, JSON.stringify(lock)); }",
  "  if (args.includes('remove')) { fs.rmSync(skillDir(), { recursive: true, force: true }); }",
  "  process.exit(0);",
  "}",
  "process.exit(2);",
];

function installFakes(root: string) {
  const bin = path.join(root, "fake-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "fake-toolchain.mjs"), fakeScriptLines.join("\n") + "\n");
  if (process.platform === "win32") {
    writeFileSync(
      path.join(bin, "npm.cmd"),
      '@echo off\r\nnode "%~dp0fake-toolchain.mjs" npm %*\r\n'
    );
    writeFileSync(
      path.join(bin, "npx.cmd"),
      '@echo off\r\nnode "%~dp0fake-toolchain.mjs" npx %*\r\n'
    );
  } else {
    for (const tool of ["npm", "npx"]) {
      const file = path.join(bin, tool);
      writeFileSync(
        file,
        `#!/bin/sh\nexec node "$(dirname "$0")/fake-toolchain.mjs" ${tool} "$@"\n`
      );
      chmodSync(file, 0o755);
    }
  }
  const record = path.join(root, "record.ndjson");
  // Deterministic agent selection: no host-agent env, lock under fake HOME.
  delete process.env.XDG_STATE_HOME;
  for (const key of Object.keys(process.env))
    if (
      key === "AI_AGENT" ||
      key === "CLAUDECODE" ||
      key.startsWith("CLAUDE_CODE") ||
      key.startsWith("CODEX") ||
      key.startsWith("OPENCODE") ||
      key.startsWith("COPILOT_") ||
      key === "GEMINI_CLI" ||
      key.startsWith("CURSOR_") ||
      key.startsWith("AIDER_") ||
      key === "ANTIGRAVITY_AGENT" ||
      key === "AUGMENT_AGENT" ||
      key === "REPL_ID"
    )
      delete process.env[key];
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ""}`;
  process.env.FAKE_RECORD = record;
  const userHome = path.join(root, "user-home");
  mkdirSync(userHome, { recursive: true });
  process.env.HOME = userHome;
  process.env.USERPROFILE = userHome;
  return {
    bin,
    record,
    userHome,
    calls: () =>
      existsSync(record)
        ? readFileSync(record, "utf8")
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as { kind: string; args: string[] })
        : [],
  };
}

function validateAgainstSchema(command: string, envelope: unknown) {
  const schema = JSON.parse(
    readFileSync(
      path.join(GUIDANCE_PATHS.schemasPath, `${command.replaceAll(" ", "-")}.output.json`),
      "utf8"
    )
  );
  const validate = new Ajv2020({ strict: true }).compile(schema);
  expect(validate(envelope), JSON.stringify(validate.errors)).toBe(true);
}

describe("first-run prompt gating", () => {
  const tty = { stdinTTY: true, stdoutTTY: true };
  it("prompts only an interactive human run with no stored choice", () => {
    expect(shouldPromptForSkill(["list"], {}, tty, false)).toBe(true);
    expect(shouldPromptForSkill(["create", "T-1"], {}, tty, false)).toBe(true);
  });

  it("never prompts with a stored preference, without a TTY, or in CI", () => {
    expect(shouldPromptForSkill(["list"], {}, tty, true)).toBe(false);
    expect(shouldPromptForSkill(["list"], {}, { stdinTTY: false, stdoutTTY: true }, false)).toBe(
      false
    );
    expect(shouldPromptForSkill(["list"], {}, { stdinTTY: true, stdoutTTY: false }, false)).toBe(
      false
    );
    expect(shouldPromptForSkill(["list"], { CI: "true" }, tty, false)).toBe(false);
  });

  it("honors OUTPOST_NO_SKILL_PROMPT=1/true/yes", () => {
    for (const value of ["1", "true", "yes", "YES"])
      expect(shouldPromptForSkill(["list"], { OUTPOST_NO_SKILL_PROMPT: value }, tty, false)).toBe(
        false
      );
    expect(shouldPromptForSkill(["list"], { OUTPOST_NO_SKILL_PROMPT: "0" }, tty, false)).toBe(true);
  });

  it("skips the prompt inside coding-agent environments, even behind a PTY", () => {
    for (const env of [
      { CLAUDECODE: "1" },
      { CLAUDE_CODE: "1" },
      { CLAUDE_CODE_ENTRYPOINT: "cli" },
      { CODEX_THREAD_ID: "x" },
      { OPENCODE: "1" },
      { AI_AGENT: "opencode" },
      { COPILOT_MODEL: "x" },
      { COPILOT_ALLOW_ALL: "1" },
      { COPILOT_GITHUB_TOKEN: "x" },
      { GEMINI_CLI: "1" },
      { CURSOR_AGENT: "1" },
      { CURSOR_EXTENSION_HOST_ROLE: "agent-exec" },
      { CURSOR_TRACE_ID: "x" },
      { ANTIGRAVITY_AGENT: "1" },
      { AUGMENT_AGENT: "1" },
      { REPL_ID: "x" },
      { AIDER_MODEL: "x" },
    ]) {
      expect(isAgentEnvironment(env), JSON.stringify(env)).toBe(true);
      expect(shouldPromptForSkill(["list"], env, tty, false)).toBe(false);
    }
    expect(isAgentEnvironment({})).toBe(false);
    expect(isAgentEnvironment({ CURSOR_EXTENSION_HOST_ROLE: "extension-host" })).toBe(false);
    expect(
      shouldPromptForSkill(["list"], { CURSOR_EXTENSION_HOST_ROLE: "extension-host" }, tty, false)
    ).toBe(true);
  });

  it("never prompts after a failed command, a stop command, or an unknown command", () => {
    expect(shouldPromptForSkill(["list"], {}, tty, false, 1)).toBe(false);
    expect(shouldPromptForSkill(["ui", "stop"], {}, tty, false)).toBe(false);
    expect(shouldPromptForSkill(["wat"], {}, tty, false)).toBe(false);
    expect(shouldPromptForSkill(["list"], {}, tty, false, 0)).toBe(true);
  });

  it("treats EOF and timeout as no answer, and Enter/y/yes as yes", async () => {
    const eof = new PassThrough();
    eof.end();
    await expect(readPromptLine(1_000, eof)).resolves.toBeNull();
    const silent = new PassThrough();
    await expect(readPromptLine(20, silent)).resolves.toBeNull();
    const answered = new PassThrough();
    answered.end("y\n");
    await expect(readPromptLine(1_000, answered)).resolves.toBe("y");
    expect(SKILL_PROMPT).toBe(
      "Install the outpost agent skill so your coding agents know how to use outpost? You'll choose which agents next. [Y/n]"
    );
  });

  it("excludes --json/--help/--version and skill, update and internal commands", () => {
    for (const args of [
      ["list", "--json"],
      ["list", "--help"],
      ["--version"],
      ["skill", "status"],
      ["skill", "install"],
      ["update"],
      ["ui"],
      ["ui", "stop"],
      ["describe"],
      ["manage"],
      [],
    ])
      expect(shouldPromptForSkill(args, {}, tty, false), args.join(" ")).toBe(false);
  });

  it("defaults empty answers to yes and accepts y/yes", () => {
    expect(parseSkillPromptAnswer("")).toBe(true);
    expect(parseSkillPromptAnswer("y")).toBe(true);
    expect(parseSkillPromptAnswer("Yes")).toBe(true);
    expect(parseSkillPromptAnswer("n")).toBe(false);
    expect(parseSkillPromptAnswer("no")).toBe(false);
  });
});

describe("version, channel and install-detection helpers", () => {
  it("infers the channel from a -dev. prerelease", () => {
    expect(inferChannel("0.0.27-dev.20261215.3")).toBe("dev");
    expect(inferChannel("1.0.0-dev.1")).toBe("dev");
    expect(inferChannel("1.0.0")).toBe("stable");
    expect(inferChannel("0.0.26")).toBe("stable");
  });

  it("recognizes placeholders and orders versions by semver precedence", () => {
    expect(isPlaceholderVersion("0.0.0-0")).toBe(true);
    expect(isPlaceholderVersion("0.0.0")).toBe(true);
    expect(isPlaceholderVersion("0.0.27-dev.1")).toBe(false);
    expect(compareVersions("1.0.1", "1.0.0")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.0-dev.1")).toBeGreaterThan(0);
    expect(compareVersions("0.0.27-dev.10", "0.0.27-dev.2")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0+build", "1.0.0")).toBe(0);
    expect(isValidVersion("1.2.3")).toBe(true);
    expect(isValidVersion("nope")).toBe(false);
    expect(isValidVersion("v1.2.3")).toBe(false);
    expect(isValidVersion("1.2.3+build")).toBe(false);
    expect(isValidVersion("1.0.0 & calc")).toBe(false);
  });

  it("runs npm/npx via this Node and the shipped cli.js on Windows, never a shell", () => {
    const winEnv = { PATH: "C:\\Users\\John Doe\\nodejs" };
    const exists = (candidate: string) =>
      candidate === "C:\\Users\\John Doe\\nodejs\\npm.cmd" ||
      candidate === "C:\\Users\\John Doe\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";
    expect(
      toolchainInvocation("npm", ["view", "x"], {
        platform: "win32",
        execPath: "C:\\Users\\John Doe\\nodejs\\node.exe",
        env: winEnv,
        exists,
      })
    ).toEqual({
      command: "C:\\Users\\John Doe\\nodejs\\node.exe",
      args: ["C:\\Users\\John Doe\\nodejs\\node_modules\\npm\\bin\\npm-cli.js", "view", "x"],
      shell: false,
    });
    // Without a shipped cli.js the .cmd fallback requires validated args.
    const noCli = (candidate: string) => candidate === "C:\\Users\\John Doe\\nodejs\\npm.cmd";
    expect(
      toolchainInvocation("npm", ["view", "x"], {
        platform: "win32",
        execPath: "C:\\nodejs\\node.exe",
        env: winEnv,
        exists: noCli,
      })
    ).toEqual({ command: "npm.cmd", args: ["view", "x"], shell: true });
    expect(() =>
      toolchainInvocation("npm", ["view", "1.0.0 & calc"], {
        platform: "win32",
        execPath: "C:\\nodejs\\node.exe",
        env: winEnv,
        exists: noCli,
      })
    ).toThrow("unsafe argument");
    expect(isSafeShellArgument("C:\\Users\\John Doe\\skill dir")).toBe(false);
    expect(() =>
      toolchainInvocation("npm", ["C:\\Users\\John Doe\\pkg"], {
        platform: "win32",
        execPath: "C:\\nodejs\\node.exe",
        env: winEnv,
        exists: noCli,
      })
    ).toThrow("unsafe argument");
    expect(() => assertSafeShellArguments("npx", ["a&b"])).toThrow("unsafe argument");
    expect(
      toolchainInvocation("npm", ["view", "x"], {
        platform: "linux",
        execPath: "/opt/node/bin/node",
        env: { PATH: "/opt/node/bin" },
        exists: () => false,
      })
    ).toEqual({ command: "npm", args: ["view", "x"], shell: false });
    expect(binaryInvocation("C:\\tools\\outpost.cmd", ["--version"], "win32").shell).toBe(true);
    expect(binaryInvocation("/opt/bin/outpost", ["--version"], "linux").shell).toBe(false);
  });

  it("compares lock entries ignoring key order but detecting real changes", () => {
    const reversed =
      '{"version":3,"skills":{"outpost":{"updatedAt":"2026-01-01T00:00:00.000Z","source":"/old","installedAt":"2026-01-01T00:00:00.000Z"}}}';
    const resorted =
      '{"skills":{"outpost":{"installedAt":"2026-01-01T00:00:00.000Z","source":"/old","updatedAt":"2026-01-01T00:00:00.000Z"}},"version":3}';
    const changed =
      '{"skills":{"outpost":{"installedAt":"2026-01-01T00:00:00.000Z","source":"/old","updatedAt":"2026-02-01T00:00:00.000Z"}},"version":3}';
    const before = parseSkillLockSnapshot(reversed);
    expect(skillLockEntryChanged(before, parseSkillLockSnapshot(resorted))).toBe(false);
    expect(skillLockEntryChanged(before, parseSkillLockSnapshot(changed))).toBe(true);
    const proto = stableStringifyLockEntry(JSON.parse('{"__proto__":{"x":1},"a":2}'));
    expect(proto).toContain('"__proto__"');
    expect(Object.hasOwn(JSON.parse(proto) as object, "__proto__")).toBe(true);
  });

  it("resolves the Skills CLI lock path like skills@1.11.0", () => {
    expect(skillLockPath({ HOME: "/home/u" })).toBe("/home/u/.agents/.skill-lock.json");
    expect(skillLockPath({ HOME: "/home/u", XDG_STATE_HOME: "/state" })).toBe(
      "/state/skills/.skill-lock.json"
    );
  });

  it("decides update exit codes (check and skill-refresh warnings exit 0)", () => {
    expect(updateExitCode({ code: undefined, check: false })).toBe(0);
    expect(updateExitCode({ code: "unsupported-install", check: true })).toBe(0);
    expect(updateExitCode({ code: "unsupported-install", check: false })).toBe(1);
    expect(updateExitCode({ code: "update-check-failed", check: true })).toBe(1);
    expect(updateExitCode({ code: "skill-refresh-failed", check: false })).toBe(0);
  });

  it("detects a global npm install by package location under npm root -g", () => {
    expect(
      isGlobalNpmInstall(
        "/usr/lib/node_modules/@abijith-suresh/outpost",
        "/usr/lib/node_modules",
        "linux"
      )
    ).toBe(true);
    expect(isGlobalNpmInstall("/home/dev/outpost/apps/cli", "/usr/lib/node_modules", "linux")).toBe(
      false
    );
    expect(
      isGlobalNpmInstall(
        "c:\\npm\\node_modules\\@abijith-suresh\\outpost",
        "C:\\npm\\node_modules",
        "win32"
      )
    ).toBe(true);
    expect(
      isGlobalNpmInstall("C:\\dev\\outpost\\apps\\cli", "C:\\npm\\node_modules", "win32")
    ).toBe(false);
    expect(newBinaryCandidates("/usr/lib/node_modules", "linux")).toEqual(["/usr/bin/outpost"]);
    expect(newBinaryCandidates("C:\\npm\\node_modules", "win32")).toEqual(["C:\\npm\\outpost.cmd"]);
  });

  it("pins the exact skills CLI flags for install and remove", () => {
    expect(SKILLS_CLI_VERSION).toBe("1.11.0");
    expect(SKILL_INSTALL_BASE_FLAGS).toEqual(["-g", "--skill", "*", "--copy", "--no-telemetry"]);
    // Non-interactive defaults to the bounded universal target, never bare
    // `-y` and never `--agent *`.
    expect(skillInstallArgs()).toEqual([
      "--yes",
      "skills@1.11.0",
      "add",
      GUIDANCE_PATHS.skillDirectory,
      "-g",
      "--skill",
      "*",
      "--copy",
      "--no-telemetry",
      "--agent",
      "universal",
      "-y",
    ]);
    expect(UNIVERSAL_AGENT_ID).toBe("universal");
    expect(boundedSkillAgents(null, {})).toEqual(["universal"]);
    expect(boundedSkillAgents(null, { CODEX_THREAD_ID: "x" })).toEqual(["universal", "codex"]);
    expect(hostAgentId({ CLAUDECODE: "1" })).toBe("claude-code");
    expect(hostAgentId({ CLAUDE_CODE_ENTRYPOINT: "cli" })).toBe("claude-code");
    expect(hostAgentId({ OPENCODE: "1" })).toBe("opencode");
    expect(hostAgentId({ AI_AGENT: "opencode" })).toBe("opencode");
    expect(hostAgentId({ COPILOT_MODEL: "x" })).toBe("github-copilot");
    expect(hostAgentId({})).toBeUndefined();
    expect(
      sanitizeAgentIds(["codex", "codex", "Bad_Agent", "-bad", "0bad", "claude-code"])
    ).toEqual(["codex", "0bad", "claude-code"]);
    // Declined preferences are never replayed; installed ones replay plus universal.
    expect(
      boundedSkillAgents({ choice: "declined", version, at: "t", agents: ["codex"] }, {})
    ).toEqual(["universal"]);
    expect(
      boundedSkillAgents({ choice: "installed", version, at: "t", agents: ["codex"] }, {})
    ).toEqual(["codex", "universal"]);
    for (const env of [{}, { CODEX_THREAD_ID: "x" }, { CLAUDECODE: "1" }]) {
      const args = skillInstallArgs(GUIDANCE_PATHS.skillDirectory, {
        interactive: false,
        agents: boundedSkillAgents(null, env),
      });
      expect(args.join(" ")).not.toContain("--agent *");
      expect(args).toContain("-y");
      expect(args.indexOf("--agent")).toBeLessThan(args.indexOf("-y"));
    }
    // Non-interactive with stored agents passes each picked agent.
    expect(
      skillInstallArgs(GUIDANCE_PATHS.skillDirectory, {
        interactive: false,
        agents: ["codex", "claude-code"],
      })
    ).toEqual([
      "--yes",
      "skills@1.11.0",
      "add",
      GUIDANCE_PATHS.skillDirectory,
      "-g",
      "--skill",
      "*",
      "--copy",
      "--no-telemetry",
      "--agent",
      "codex",
      "claude-code",
      "-y",
    ]);
    // Interactive: base only, so the Skills CLI shows its own picker.
    expect(skillInstallArgs(GUIDANCE_PATHS.skillDirectory, { interactive: true })).toEqual([
      "--yes",
      "skills@1.11.0",
      "add",
      GUIDANCE_PATHS.skillDirectory,
      "-g",
      "--skill",
      "*",
      "--copy",
      "--no-telemetry",
    ]);
    expect(skillRemoveArgs()).toEqual([
      "--yes",
      "skills@1.11.0",
      "remove",
      "outpost",
      "-g",
      "-y",
      "--no-telemetry",
    ]);
  });
});

describe("skill install, status and remove", () => {
  it("stores nothing when the install subprocess fails", async () => {
    const root = createTempDir();
    const fakes = installFakes(root);
    const home = useHome();
    process.env.FAKE_NPX_EXIT = "3";
    const error = await fail("skill", "install");
    expect(error).toMatchObject({ code: "GUIDANCE_FAILED", reason: "operation-failed" });
    expect(await ok("skill", "status")).toMatchObject({
      installed: false,
      installedVersion: null,
      cliVersion: version,
      choice: null,
      agents: [],
      matchesBundled: false,
      preference: null,
    });
    expect(existsSync(path.join(home, "preferences.json"))).toBe(false);
    expect(existsSync(path.join(home, "config.json"))).toBe(false);
    expect(fakes.calls()).toEqual([{ kind: "npx", args: [...skillInstallArgs()] }]);
  });

  it("installs, reports status and removes with the preference stored", async () => {
    const root = createTempDir();
    const fakes = installFakes(root);
    const home = useHome();

    expect(await ok("skill", "status")).toMatchObject({
      installed: false,
      choice: null,
      preference: null,
    });

    const installed = await ok("skill", "install");
    expect(installed).toMatchObject({
      installed: true,
      installedVersion: version,
      cliVersion: version,
      choice: "installed",
      matchesBundled: true,
    });
    validateAgainstSchema("skill install", {
      ok: true,
      command: "skill install",
      data: installed,
      exitCode: 0,
    });
    const stored = readJson(path.join(home, "preferences.json")).skill;
    expect(stored).toMatchObject({ choice: "installed", version, agents: ["universal"] });
    expect(typeof stored.at).toBe("string");
    expect(existsSync(path.join(home, "config.json"))).toBe(false);
    expect(existsSync(path.join(fakes.userHome, ".agents", "skills", "outpost", "SKILL.md"))).toBe(
      true
    );

    const status = await ok("skill", "status");
    expect(status).toMatchObject({
      installed: true,
      installedVersion: version,
      choice: "installed",
      agents: ["universal"],
      matchesBundled: true,
      preference: stored,
    });
    validateAgainstSchema("skill status", {
      ok: true,
      command: "skill status",
      data: status,
      exitCode: 0,
    });

    const removed = await ok("skill", "remove");
    expect(removed).toMatchObject({
      installed: false,
      installedVersion: null,
      choice: "declined",
      agents: [],
      matchesBundled: false,
    });
    expect(readJson(path.join(home, "preferences.json")).skill).toMatchObject({
      choice: "declined",
      version,
      agents: [],
    });
    expect(existsSync(path.join(fakes.userHome, ".agents", "skills", "outpost", "SKILL.md"))).toBe(
      false
    );
    expect(fakes.calls().filter((call) => call.kind === "npx")).toEqual([
      { kind: "npx", args: [...skillInstallArgs()] },
      { kind: "npx", args: [...skillRemoveArgs()] },
    ]);
  });

  it("never replays a declined preference's agents; replays installed picks plus universal", async () => {
    const root = createTempDir();
    const fakes = installFakes(root);
    const home = useHome();
    mkdirSync(home, { recursive: true });
    const seed = (choice: string, agents: string[]) =>
      writeFileSync(
        path.join(home, "preferences.json"),
        JSON.stringify({ skill: { choice, version, at: "2026-01-01T00:00:00.000Z", agents } })
      );
    seed("declined", ["codex"]);
    expect(await ok("skill", "install")).toMatchObject({ installed: true, agents: ["universal"] });
    seed("installed", ["codex"]);
    expect(await ok("skill", "install")).toMatchObject({
      installed: true,
      agents: ["codex", "universal"],
    });
    expect(fakes.calls().filter((call) => call.kind === "npx")).toEqual([
      {
        kind: "npx",
        args: [
          ...skillInstallArgs(GUIDANCE_PATHS.skillDirectory, {
            interactive: false,
            agents: ["universal"],
          }),
        ],
      },
      {
        kind: "npx",
        args: [
          ...skillInstallArgs(GUIDANCE_PATHS.skillDirectory, {
            interactive: false,
            agents: ["codex", "universal"],
          }),
        ],
      },
    ]);
    expect(readJson(path.join(home, "preferences.json")).skill).toMatchObject({
      choice: "installed",
      agents: ["codex", "universal"],
    });
  });

  it("a cancelled picker installs landed nothing: fails and stores nothing", async () => {
    const root = createTempDir();
    installFakes(root);
    const home = useHome();
    process.env.FAKE_NPX_CANCEL = "1";
    expect(await fail("skill", "install")).toMatchObject({
      code: "GUIDANCE_FAILED",
      reason: "operation-failed",
    });
    expect(existsSync(path.join(home, "preferences.json"))).toBe(false);
    expect(await ok("skill", "status")).toMatchObject({ installed: false, choice: null });
  });

  it("stores no agents when the lock's lastSelectedAgents did not change", async () => {
    const root = createTempDir();
    const fakes = installFakes(root);
    const home = useHome();
    const agentsDir = path.join(fakes.userHome, ".agents");
    mkdirSync(agentsDir, { recursive: true });
    writeFileSync(
      path.join(agentsDir, ".skill-lock.json"),
      JSON.stringify({ version: 3, skills: {}, lastSelectedAgents: ["codex"] })
    );
    const data = await Effect.runPromise(
      installSkill(version, { interactive: true, home }).pipe(Effect.provide(NodeServices.layer))
    );
    expect(data).toMatchObject({ installed: true, agents: [] });
    expect(readJson(path.join(home, "preferences.json")).skill).toMatchObject({
      choice: "installed",
      agents: [],
    });
  });

  it("reads picked agents from the Skills CLI lock after an interactive install", async () => {
    const root = createTempDir();
    const fakes = installFakes(root);
    const home = useHome();
    delete process.env.XDG_STATE_HOME;
    process.env.FAKE_NPX_LOCK_AGENTS = JSON.stringify(["codex", "claude-code"]);
    const data = await Effect.runPromise(
      installSkill(version, { interactive: true, home }).pipe(Effect.provide(NodeServices.layer))
    );
    expect(data).toMatchObject({ installed: true, agents: ["codex", "claude-code"] });
    expect(fakes.calls()).toEqual([
      {
        kind: "npx",
        args: [...skillInstallArgs(GUIDANCE_PATHS.skillDirectory, { interactive: true })],
      },
    ]);
    expect(readJson(path.join(home, "preferences.json")).skill).toMatchObject({
      choice: "installed",
      agents: ["codex", "claude-code"],
    });
  });

  it("a re-sorted but unchanged lock entry after confirm-cancel is not landed", async () => {
    const root = createTempDir();
    const fakes = installFakes(root);
    const home = useHome();
    const agentsDir = path.join(fakes.userHome, ".agents");
    mkdirSync(agentsDir, { recursive: true });
    // Pre-existing entry with reversed keys, as written by skills ≤1.9.
    writeFileSync(
      path.join(agentsDir, ".skill-lock.json"),
      '{"version":3,"skills":{"outpost":{"updatedAt":"2026-01-01T00:00:00.000Z","source":"/old","installedAt":"2026-01-01T00:00:00.000Z"}},"lastSelectedAgents":["codex"]}\n'
    );
    process.env.FAKE_NPX_CANCEL = "1";
    process.env.FAKE_NPX_RESORT_LOCK = "1";
    await expect(
      Effect.runPromise(
        installSkill(version, { interactive: true, home }).pipe(Effect.provide(NodeServices.layer))
      )
    ).rejects.toThrowError(/cancelled/);
    expect(existsSync(path.join(home, "preferences.json"))).toBe(false);
  });

  it("an oversize lock never reads as landed", async () => {
    const root = createTempDir();
    const fakes = installFakes(root);
    const home = useHome();
    const agentsDir = path.join(fakes.userHome, ".agents");
    mkdirSync(agentsDir, { recursive: true });
    writeFileSync(
      path.join(agentsDir, ".skill-lock.json"),
      JSON.stringify({
        version: 3,
        skills: {},
        pad: "x".repeat(1024 * 1024),
      })
    );
    await expect(
      Effect.runPromise(
        installSkill(version, { interactive: true, home }).pipe(Effect.provide(NodeServices.layer))
      )
    ).rejects.toThrowError(/cancelled/);
    expect(existsSync(path.join(home, "preferences.json"))).toBe(false);
  });

  it("a malformed lock is treated as empty and a fresh entry still lands", async () => {
    const root = createTempDir();
    const fakes = installFakes(root);
    const home = useHome();
    const agentsDir = path.join(fakes.userHome, ".agents");
    mkdirSync(agentsDir, { recursive: true });
    writeFileSync(path.join(agentsDir, ".skill-lock.json"), "{not json");
    const data = await Effect.runPromise(
      installSkill(version, { interactive: true, home }).pipe(Effect.provide(NodeServices.layer))
    );
    expect(data).toMatchObject({ installed: true });
  });

  it("a new updatedAt in the lock entry still counts as landed", async () => {
    const root = createTempDir();
    const fakes = installFakes(root);
    const home = useHome();
    const agentsDir = path.join(fakes.userHome, ".agents");
    mkdirSync(agentsDir, { recursive: true });
    writeFileSync(
      path.join(agentsDir, ".skill-lock.json"),
      '{"version":3,"skills":{"outpost":{"updatedAt":"2026-01-01T00:00:00.000Z","source":"/old","installedAt":"2026-01-01T00:00:00.000Z"}},"lastSelectedAgents":["codex"]}\n'
    );
    const data = await Effect.runPromise(
      installSkill(version, { interactive: true, home }).pipe(Effect.provide(NodeServices.layer))
    );
    expect(data).toMatchObject({ installed: true, agents: [] });
    expect(readJson(path.join(home, "preferences.json")).skill).toMatchObject({
      choice: "installed",
    });
  });

  it("does not trust the preference when the canonical copy is gone or stale", async () => {
    const root = createTempDir();
    const fakes = installFakes(root);
    useHome();
    await ok("skill", "install");
    writeFileSync(path.join(fakes.userHome, ".agents", "skills", "outpost", "SKILL.md"), "stale");
    expect(await ok("skill", "status")).toMatchObject({
      installed: true,
      matchesBundled: false,
    });
    rmSync(path.join(fakes.userHome, ".agents", "skills", "outpost"), {
      recursive: true,
      force: true,
    });
    expect(await ok("skill", "status")).toMatchObject({
      installed: false,
      installedVersion: null,
      matchesBundled: false,
    });
  });

  it("installs with fake tools under a path containing spaces", async () => {
    const root = createTempDir("outpost test-");
    expect(root).toContain(" ");
    installFakes(root);
    useHome();
    expect(await ok("skill", "install")).toMatchObject({ installed: true, matchesBundled: true });
  });

  it("refuses cold-only commands inside a warm runtime", async () => {
    installFakes(createTempDir());
    useHome();
    process.env.OUTPOST_WARM_RUNTIME = "1";
    expect(await fail("skill", "status")).toMatchObject({
      code: "GUIDANCE_FAILED",
      reason: "operation-failed",
    });
    expect((await ok("describe", "update")).execution).toBe("cold");
    expect((await ok("describe", "create")).execution).toBe("warm");
  });
});

describe("outpost update", () => {
  it("refuses a placeholder release without installing", async () => {
    const root = createTempDir();
    const fakes = installFakes(root);
    useHome();
    process.env.FAKE_NPM_VIEW = "0.0.0-0";
    const data = await partial("update");
    expect(data).toEqual({
      channel: inferredChannel,
      from: version,
      to: "0.0.0-0",
      check: false,
      updateAvailable: false,
      installMethod: "unsupported",
      updated: false,
      skillRefreshed: false,
      managerStopped: false,
      reportedVersion: null,
      code: "no-stable-release",
    });
    validateAgainstSchema("update", { ok: false, command: "update", data, exitCode: 1 });
    expect(fakes.calls()).toEqual([
      { kind: "npm", args: ["view", `${PACKAGE_NAME}@${inferredDistTag}`, "version"] },
      { kind: "npm", args: ["root", "-g"] },
    ]);
  });

  it("refuses an older inferred-channel target but allows an explicit downgrade channel", async () => {
    const root = createTempDir();
    const fakes = installFakes(root);
    useHome();
    process.env.FAKE_NPM_VIEW = "0.0.1";
    process.env.FAKE_NPM_ROOT = path.join(root, "global", "node_modules");
    expect(await partial("update")).toMatchObject({
      code: "downgrade",
      to: "0.0.1",
      updateAvailable: false,
    });
    expect(await partial("update", "--channel", "dev")).toMatchObject({
      channel: "dev",
      code: "unsupported-install",
      to: "0.0.1",
    });
    expect(fakes.calls().filter((call) => call.args[0] === "install")).toEqual([]);
  });

  it("an explicit-downgrade --check headline says channel switch, not update available", async () => {
    const root = createTempDir();
    installFakes(root);
    useHome();
    process.env.FAKE_NPM_VIEW = "0.0.1";
    process.env.FAKE_NPM_ROOT = path.join(root, "global", "node_modules");
    const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    out.mockClear();
    expect(await runCli(["update", "--check", "--channel", "dev"])).toBe(0);
    const text = out.mock.calls.map((call) => String(call[0])).join("\n");
    expect(text).toContain("Channel switch available");
    expect(text).not.toContain("Update available:");
  });

  it("--check reports without touching install state, for any install method", async () => {
    const root = createTempDir();
    const fakes = installFakes(root);
    useHome();
    process.env.FAKE_NPM_VIEW = newerVersion;
    process.env.FAKE_NPM_ROOT = path.join(root, "elsewhere", "node_modules");
    const data = await ok("update", "--check");
    expect(data).toMatchObject({
      channel: inferredChannel,
      from: version,
      to: newerVersion,
      check: true,
      updateAvailable: true,
      installMethod: "unsupported",
      updated: false,
      skillRefreshed: false,
      code: "unsupported-install",
    });
    expect(fakes.calls()).toEqual([
      { kind: "npm", args: ["view", `${PACKAGE_NAME}@${inferredDistTag}`, "version"] },
      { kind: "npm", args: ["root", "-g"] },
    ]);
  });

  it("--check exits 1 only when the lookup itself fails", async () => {
    installFakes(createTempDir());
    useHome();
    process.env.FAKE_NPM_VIEW = newerVersion;
    process.env.FAKE_NPM_VIEW_EXIT = "2";
    const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    out.mockClear();
    expect(await runCli(["update", "--check", "--json"])).toBe(1);
    const envelope = JSON.parse(String(out.mock.calls[0]?.[0]));
    expect(envelope.data).toMatchObject({
      code: "update-check-failed",
      installMethod: "unknown",
      updateAvailable: false,
    });
  });

  it("rejects an unknown channel", async () => {
    installFakes(createTempDir());
    useHome();
    expect(await fail("update", "--channel", "beta")).toMatchObject({
      code: "INVALID_ARGUMENT",
      reason: "invalid-arguments",
    });
  });

  it("prints the exact install command for a non-global install", async () => {
    const root = createTempDir();
    installFakes(root);
    useHome();
    process.env.FAKE_NPM_VIEW = newerVersion;
    process.env.FAKE_NPM_ROOT = path.join(root, "elsewhere", "node_modules");
    const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    out.mockClear();
    err.mockClear();
    expect(await runCli(["update"])).toBe(1);
    expect(out.mock.calls.map((call) => String(call[0])).join("\n")).toContain(
      `npm install -g ${PACKAGE_NAME}@${newerVersion}`
    );
  });

  it("stops the manager, installs the exact version, verifies and refreshes the skill", async () => {
    const root = createTempDir();
    const fakes = installFakes(root);
    const home = useHome();
    await ok("skill", "install");
    const prefix = path.join(root, "prefix");
    const globalRoot =
      process.platform === "win32"
        ? path.join(prefix, "node_modules")
        : path.join(prefix, "lib", "node_modules");
    const packageRoot = path.join(globalRoot, "@abijith-suresh", "outpost");
    mkdirSync(packageRoot, { recursive: true });
    process.env.FAKE_PREFIX = prefix;
    process.env.FAKE_NPM_ROOT = globalRoot;
    process.env.FAKE_NPM_VIEW = newerVersion;

    const data = await Effect.runPromise(
      runUpdate({ version, asJson: true, packageRoot, home }).pipe(
        Effect.provide(NodeServices.layer)
      )
    );
    expect(data).toEqual({
      channel: inferredChannel,
      from: version,
      to: newerVersion,
      check: false,
      updateAvailable: true,
      installMethod: "global-npm",
      updated: true,
      skillRefreshed: true,
      managerStopped: false,
      reportedVersion: null,
    });
    const calls = fakes.calls();
    expect(calls).toContainEqual({
      kind: "npm",
      args: ["view", `${PACKAGE_NAME}@${inferredDistTag}`, "version"],
    });
    expect(calls).toContainEqual({ kind: "npm", args: ["root", "-g"] });
    expect(calls).toContainEqual({
      kind: "npm",
      args: ["install", "-g", `${PACKAGE_NAME}@${newerVersion}`],
    });
    expect(calls).toContainEqual({ kind: "bundled", args: ["--version"] });
    expect(calls).toContainEqual({ kind: "bundled", args: ["skill", "install"] });
  });

  function updateFixture() {
    const root = createTempDir();
    const fakes = installFakes(root);
    const home = useHome();
    const prefix = path.join(root, "prefix");
    const globalRoot =
      process.platform === "win32"
        ? path.join(prefix, "node_modules")
        : path.join(prefix, "lib", "node_modules");
    const packageRoot = path.join(globalRoot, "@abijith-suresh", "outpost");
    mkdirSync(packageRoot, { recursive: true });
    process.env.FAKE_PREFIX = prefix;
    process.env.FAKE_NPM_ROOT = globalRoot;
    process.env.FAKE_NPM_VIEW = newerVersion;
    return { fakes, home, prefix, globalRoot, packageRoot };
  }

  const runFixtureUpdate = (fixture: ReturnType<typeof updateFixture>) =>
    Effect.runPromise(
      runUpdate({
        version,
        asJson: true,
        packageRoot: fixture.packageRoot,
        home: fixture.home,
      }).pipe(Effect.provide(NodeServices.layer))
    );

  it("runs with a stamped dev version (the Publish dev-build shape)", async () => {
    const fixture = updateFixture();
    process.env.FAKE_NPM_VIEW = "1.0.0-dev.20261216.1";
    const data = await Effect.runPromise(
      runUpdate({
        version: "1.0.0-dev.20261215.25",
        asJson: true,
        packageRoot: fixture.packageRoot,
        home: fixture.home,
      }).pipe(Effect.provide(NodeServices.layer))
    );
    expect(data).toMatchObject({
      channel: "dev",
      from: "1.0.0-dev.20261215.25",
      to: "1.0.0-dev.20261216.1",
      updated: true,
    });
    expect(fixture.fakes.calls()).toContainEqual({
      kind: "npm",
      args: ["view", `${PACKAGE_NAME}@dev`, "version"],
    });
  });

  it("install-failed recovery targets the version the entry actually reports", async () => {
    const fixture = updateFixture();
    process.env.FAKE_NPM_INSTALL_EXIT = "1";
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const data = await runFixtureUpdate(fixture);
    expect(data).toMatchObject({
      code: "install-failed",
      updated: false,
      to: newerVersion,
      reportedVersion: newerVersion,
    });
    expect(err.mock.calls.map((call) => String(call[0])).join("\n")).toContain(
      `Recovery command: npm install -g ${PACKAGE_NAME}@${newerVersion}`
    );
  });

  it("verify-failed reports updated:true because the files landed", async () => {
    const fixture = updateFixture();
    process.env.FAKE_BUNDLED_VERSION = "0.0.0";
    const data = await runFixtureUpdate(fixture);
    expect(data).toMatchObject({ code: "verify-failed", updated: true, to: newerVersion });
  });

  it("a failed skill refresh after a successful update is a warning (exit 0)", async () => {
    const fixture = updateFixture();
    await ok("skill", "install");
    process.env.FAKE_BUNDLED_SKILL_EXIT = "1";
    const data = await runFixtureUpdate(fixture);
    expect(data).toMatchObject({
      code: "skill-refresh-failed",
      updated: true,
      skillRefreshed: false,
    });
    expect(updateExitCode(data)).toBe(0);
  });

  it("refuses to install when the manager cannot be stopped cleanly", async () => {
    const root = createTempDir();
    installFakes(root);
    const home = useHome();
    const prefix = path.join(root, "prefix");
    const globalRoot =
      process.platform === "win32"
        ? path.join(prefix, "node_modules")
        : path.join(prefix, "lib", "node_modules");
    const packageRoot = path.join(globalRoot, "@abijith-suresh", "outpost");
    mkdirSync(packageRoot, { recursive: true });
    const uiDir = path.join(home, ".ui");
    mkdirSync(uiDir, { recursive: true });
    writeFileSync(path.join(uiDir, "state.json"), "{");
    process.env.FAKE_PREFIX = prefix;
    process.env.FAKE_NPM_ROOT = globalRoot;
    process.env.FAKE_NPM_VIEW = newerVersion;

    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const data = await Effect.runPromise(
      runUpdate({ version, asJson: true, packageRoot, home }).pipe(
        Effect.provide(NodeServices.layer)
      )
    );
    expect(data).toMatchObject({ updated: false, code: "manager-stop-failed", to: newerVersion });
    expect(err.mock.calls.map((call) => String(call[0])).join("\n")).toContain(
      "Run outpost ui stop, then run update again"
    );
  });
});

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { parseNpmPackOutput } from "../../../scripts/npm-command.mjs";
import { verifyManagedWorkflow } from "./managed-smoke.mjs";
import { ManagerFixtureCleanupError, verifyManagerWorkflow } from "./manager-smoke.mjs";
import { verifyInstalledRuntime } from "./runtime-dependencies.mjs";

const require = createRequire(import.meta.url);
const { engines, version } = require("../package.json");
const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const smokeRoot = mkdtempSync(join(tmpdir(), "outpost smoke-"));
const packDir = join(smokeRoot, "pack");
const installPrefix = join(smokeRoot, "global");
const outpostHome = join(smokeRoot, "home");
const npmPrefixEnv = {
  NPM_CONFIG_PREFIX: installPrefix,
  npm_config_global_prefix: installPrefix,
  npm_config_prefix: installPrefix,
};

let cleaned = false;
let preserveFixture = false;

function cleanup() {
  if (cleaned || preserveFixture) return;
  cleaned = true;
  if (existsSync(join(outpostHome, ".ui", "state.json"))) {
    try {
      runInstalled(["ui", "stop"], { OUTPOST_HOME: outpostHome });
    } catch {}
  }
  rmSync(smokeRoot, { recursive: true, force: true });
}

function handleSignal(signal, exitCode) {
  process.once(signal, () => {
    cleanup();
    process.exit(exitCode);
  });
}

handleSignal("SIGINT", 130);
handleSignal("SIGTERM", 143);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? projectRoot,
    encoding: "utf8",
    env: { ...process.env, ...options.env },
    shell: options.shell ?? false,
  });

  if (result.error) {
    throw result.error;
  }

  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function assertSuccess(result, label) {
  assert.equal(
    result.status,
    0,
    `${label} failed\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`
  );
}

function runNpm(args, options) {
  // npm supplies its own entry point. Direct Node execution preserves argv on
  // Windows without cmd.exe interpreting paths or arguments as shell syntax.
  assert.ok(process.env.npm_execpath, "Run this script through npm run test:smoke");
  return run(process.execPath, [process.env.npm_execpath, ...args], options);
}

function getInstalledBinPath() {
  return process.platform === "win32"
    ? join(installPrefix, "outpost.cmd")
    : join(installPrefix, "bin", "outpost");
}

function runInstalled(args, env) {
  const options = { env, cwd: smokeRoot };
  if (process.platform !== "win32") return run(getInstalledBinPath(), args, options);
  // Exercise the installed .cmd shim through native PowerShell, with literals
  // encoded separately from the process command line (including spaces/Unicode).
  const quote = (value) => `'${value.replaceAll("'", "''")}'`;
  const script = [
    "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
    "$OutputEncoding = [Console]::OutputEncoding",
    `& ${[getInstalledBinPath(), ...args].map(quote).join(" ")}`,
    "exit $LASTEXITCODE",
  ].join("\n");
  return run(
    "powershell.exe",
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    options
  );
}

try {
  const [mode, packedTarball, ...extra] = process.argv.slice(2);
  assert(
    mode === undefined ||
      (mode === "--tarball" && packedTarball && isAbsolute(packedTarball) && extra.length === 0),
    "Use --tarball /absolute/path/to/package.tgz to check an existing build"
  );
  const npmVersionResult = runNpm(["--version"]);
  assertSuccess(npmVersionResult, "read effective npm version");
  const npmVersion = npmVersionResult.stdout.trim();
  process.stdout.write(`Toolchain: Node ${process.versions.node}, npm ${npmVersion}\n`);

  let tarball = packedTarball;
  if (!tarball) {
    console.log("Building...");
    assertSuccess(runNpm(["run", "build"]), "npm run build");

    mkdirSync(packDir, { recursive: true });
    console.log(`Packing to ${packDir}...`);
    const packResult = runNpm([
      "pack",
      "--json",
      "--ignore-scripts",
      "--pack-destination",
      packDir,
    ]);
    assertSuccess(packResult, "npm pack");

    const packOutput = parseNpmPackOutput(packResult.stdout);
    assert.equal(packOutput.length, 1, "npm pack should produce one tarball");
    tarball = join(packDir, packOutput[0].filename);
  }

  assert.ok(
    !existsSync(join(smokeRoot, "empty-npm-cache")),
    "Install must start with an empty npm cache"
  );
  console.log(`Installing ${tarball} to ${installPrefix} with an empty npm cache...`);
  const installResult = runNpm(
    [
      "install",
      "--global",
      tarball,
      "--prefer-online",
      "--offline=false",
      "--cache",
      join(smokeRoot, "empty-npm-cache"),
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    {
      env: npmPrefixEnv,
    }
  );
  assertSuccess(installResult, "global packed-package install");

  const globalRootResult = runNpm(["root", "--global"], {
    env: npmPrefixEnv,
  });
  assertSuccess(globalRootResult, "resolve global package root");
  const installedPackage = join(globalRootResult.stdout.trim(), "@abijith-suresh", "outpost");
  console.log(
    `Installed runtime tree: ${JSON.stringify(verifyInstalledRuntime(installedPackage))}`
  );

  console.log("Test: importing packed package is side-effect-free");
  const importResult = run(process.execPath, [
    "--input-type=module",
    "--eval",
    [
      `import { runCli } from ${JSON.stringify(pathToFileURL(join(installedPackage, "dist", "index.js")).href)};`,
      'if (typeof runCli !== "function") throw new TypeError("runCli missing");',
      'process.stdout.write("OK\\n");',
    ].join("\n"),
  ]);
  assert.equal(importResult.status, 0);
  assert.equal(importResult.stdout, "OK\n");
  assert.equal(importResult.stderr, "");

  console.log("Test: lazy startup through the installed runCli API");
  const lazyResult = run(process.execPath, [
    "--input-type=module",
    "--eval",
    [
      'import { registerHooks } from "node:module";',
      "const loaded = []; registerHooks({ load(url, context, next) { loaded.push(url); return next(url, context); } });",
      `const { runCli } = await import(${JSON.stringify(pathToFileURL(join(installedPackage, "dist", "index.js")).href)});`,
      'await runCli(["--version"]); await runCli(["--help"]);',
      'if (loaded.some(url => /node_modules\\/(effect|@effect)\\//.test(url))) throw new Error("Fast startup loaded Effect runtime");',
      'await runCli(["describe", "doctor", "--json"]);',
      'if (loaded.some(url => /\\/(program|runtime)\\.js$|\\/commands\\/(create|repo-add)\\.js$/.test(url))) throw new Error("Discovery loaded mutation handlers");',
      'process.stdout.write("LAZY OK\\n");',
    ].join("\n"),
  ]);
  assertSuccess(lazyResult, "lazy installed API");
  assert.ok(lazyResult.stdout.endsWith("LAZY OK\n"));

  console.log("Test: installed offline skill, schema documents and scoped-package man link");
  const installedManifest = JSON.parse(
    readFileSync(join(installedPackage, "package.json"), "utf8")
  );
  assert.deepEqual(installedManifest.engines, engines);
  assert.equal(Object.keys(installedManifest.dependencies).length, 3);
  assert.equal(installedManifest.dependencies.ajv, undefined);
  const locations = runInstalled(["skill", "path", "--json"]);
  assertSuccess(locations, "installed guidance paths");
  const assets = JSON.parse(locations.stdout).data;
  assert.equal(
    realpathSync(assets.skillPath),
    realpathSync(join(installedPackage, "skills", "outpost", "SKILL.md"))
  );
  const schemaIndex = JSON.parse(readFileSync(join(assets.schemasPath, "index.json"), "utf8"));
  for (const entry of schemaIndex.schemas) {
    const schema = JSON.parse(readFileSync(join(assets.schemasPath, entry.path), "utf8"));
    // Synchronous compilation has no remote loader, so unresolved references fail offline.
    new Ajv2020({ strict: true }).compile(schema);
  }
  const createInput = new Ajv2020({ strict: true }).compile(
    JSON.parse(readFileSync(join(assets.schemasPath, "create.input.json"), "utf8"))
  );
  for (const [input, expected] of [
    [{ arguments: { ticket: ["TCK-1"] }, options: { "--repo": ["id"] } }, true],
    [
      { arguments: { ticket: ["TCK-1"] }, options: { "--repo": ["id"], "--reuse-branch": ["x"] } },
      false,
    ],
  ]) {
    assert.equal(createInput(input), expected, JSON.stringify(createInput.errors));
  }
  const validateInstalled = (command, output) => {
    const schema = JSON.parse(
      readFileSync(join(assets.schemasPath, `${command.replaceAll(" ", "-")}.output.json`), "utf8")
    );
    const validate = new Ajv2020({ strict: true }).compile(schema);
    assert.ok(validate(output), JSON.stringify(validate.errors));
  };
  console.log("Test: installed schema identity rejects corruption and command substitution");
  const fullDiscovery = runInstalled(["describe", "--json"]);
  assertSuccess(fullDiscovery, "all installed schema identities");
  validateInstalled("describe", JSON.parse(fullDiscovery.stdout));
  for (const entry of schemaIndex.schemas.filter((entry) => entry.kind === "output")) {
    const described = runInstalled(["describe", ...entry.command.split(" "), "--json"]);
    assertSuccess(described, `valid installed schema ${entry.command}`);
    const expected = JSON.parse(readFileSync(join(assets.schemasPath, entry.path), "utf8"));
    delete expected.$schema;
    assert.deepEqual(JSON.parse(described.stdout).data.outputSchema, expected);
  }
  const doctorAsset = join(assets.schemasPath, "doctor.output.json");
  const originalDoctor = readFileSync(doctorAsset);
  const malformedNested = JSON.parse(originalDoctor.toString("utf8"));
  malformedNested.anyOf[0].properties.data.properties.status = { type: "not-a-type" };
  const invalidKeyword = JSON.parse(originalDoctor.toString("utf8"));
  invalidKeyword.anyOf[0].required = "ok";
  const corruptAssets = [
    ["syntax", "{"],
    ["null", "null"],
    ["number", "42"],
    ["string", '"schema"'],
    ["boolean", "true"],
    ["array", "[]"],
    ["empty object", "{}"],
    ["invalid type", '{"type":"definitely-not-a-type"}'],
    ["malformed nested schema", JSON.stringify(malformedNested)],
    ["invalid keyword value", JSON.stringify(invalidKeyword)],
    ["valid wrong result schema", '{"type":"string"}'],
    ["valid wrong command schema", readFileSync(join(assets.schemasPath, "repo-add.output.json"))],
    ["changed formatting", Buffer.concat([originalDoctor, Buffer.from("\n")])],
  ];
  try {
    for (const [name, content] of corruptAssets) {
      writeFileSync(doctorAsset, content);
      for (const args of [
        ["describe", "doctor", "--json"],
        ["describe", "--json"],
      ]) {
        const refused = runInstalled(args);
        assert.equal(refused.status, 1, name);
        assert.equal(refused.stdout, "", name);
        const failure = JSON.parse(refused.stderr);
        assert.equal(failure.ok, false, name);
        assert.equal(failure.command, "describe", name);
        assert.equal(failure.error.reason, "invalid-state", name);
        validateInstalled("describe", failure);
      }
    }
  } finally {
    writeFileSync(doctorAsset, originalDoctor);
  }
  assertSuccess(runInstalled(["describe", "--json"]), "restored installed schema identities");

  validateInstalled("skill path", JSON.parse(locations.stdout));
  for (const topic of ["overview", "commands", "recovery", "schemas"]) {
    const docs = runInstalled(["docs", topic, "--json"]);
    assertSuccess(docs, `installed docs ${topic}`);
    validateInstalled("docs", JSON.parse(docs.stdout));
  }
  const exported = runInstalled(["skill", "export", join(smokeRoot, "exported"), "--json"]);
  assertSuccess(exported, "explicit skill export");
  const exportedData = JSON.parse(exported.stdout);
  validateInstalled("skill export", exportedData);
  const portable = exportedData.data.skillPath;
  assert.equal(readFileSync(portable, "utf8"), readFileSync(assets.skillPath, "utf8"));
  const refusal = runInstalled(["skill", "export", join(smokeRoot, "exported"), "--json"]);
  assert.equal(refusal.status, 1);
  assert.equal(refusal.stdout, "");
  validateInstalled("skill export", JSON.parse(refusal.stderr));
  assert.equal(readFileSync(portable, "utf8"), readFileSync(assets.skillPath, "utf8"));
  assert.deepEqual(installedManifest.man, ["man/outpost.1"]);
  const installedManPage = join(installedPackage, "man", "outpost.1");
  assert.ok(existsSync(installedManPage));
  // npm 12 removed global man-page symlinks. npm 11 still creates one on Unix.
  if (process.platform !== "win32" && npmVersion.startsWith("11.")) {
    const manLink = join(installPrefix, "share", "man", "man1", "outpost.1");
    assert.equal(realpathSync(manLink), realpathSync(installedManPage));
  }

  console.log("Test: outpost --help");
  const helpResult = runInstalled(["--help"]);
  assert.equal(helpResult.status, 0);
  assert.match(helpResult.stdout, /Usage:\n {2}outpost <command> \[options\]/);
  assert.equal(helpResult.stderr, "");

  console.log("Test: outpost --version");
  const versionResult = runInstalled(["--version"]);
  assert.equal(versionResult.status, 0);
  assert.equal(versionResult.stdout, `${version}\n`);
  assert.equal(versionResult.stderr, "");

  console.log("Test: outpost wat (unknown command)");
  const unknownResult = runInstalled(["wat"]);
  assert.equal(unknownResult.status, 1);
  assert.equal(unknownResult.stdout, "");
  assert.match(unknownResult.stderr, /^Unknown command: wat/);

  console.log("Test: outpost wat --json (unknown command)");
  const unknownJsonResult = runInstalled(["wat", "--json"]);
  assert.equal(unknownJsonResult.status, 1);
  assert.equal(unknownJsonResult.stdout, "");
  const unknownJson = JSON.parse(unknownJsonResult.stderr);
  assert.equal(unknownJson.command, null);
  assert.equal(unknownJson.error.code, "UNKNOWN_COMMAND");
  assert.equal(unknownJson.error.reason, "invalid-arguments");

  console.log("Test: installed command contract");
  const discovery = runInstalled(["describe", "create", "--json"]);
  assertSuccess(discovery, "installed describe");
  const contract = JSON.parse(discovery.stdout).data;
  assert.equal(contract.cliVersion, version);
  assert.equal(contract.contractVersion, schemaIndex.contractVersion);
  assert.equal(contract.network, "fetch");
  assert.ok(contract.inputSchema.properties.options.properties["--offline"]);
  assert.ok(contract.outputSchema.anyOf.length >= 2);

  console.log("Test: duplicate --json");
  const duplicateJsonResult = runInstalled(["doctor", "--json", "--json"]);
  assert.equal(duplicateJsonResult.status, 1);
  assert.equal(duplicateJsonResult.stdout, "");
  const duplicateJson = JSON.parse(duplicateJsonResult.stderr);
  assert.equal(duplicateJson.command, "doctor");
  assert.equal(duplicateJson.error.code, "INVALID_ARGUMENT");

  console.log("Test: outpost create --json (missing selection)");
  const createResult = runInstalled(["create", "TCK-1", "--json"]);
  assert.equal(createResult.status, 1);
  assert.equal(createResult.stdout, "");
  const createError = JSON.parse(createResult.stderr);
  assert.equal(createError.command, "create");
  assert.equal(createError.error.reason, "invalid-arguments");
  validateInstalled("create", createError);

  console.log("Test: doctor health and refused earlier state");
  const commandEnv = { OUTPOST_HOME: outpostHome };
  const healthyDoctorResult = runInstalled(["doctor", "--json"], commandEnv);
  assert.equal(healthyDoctorResult.status, 0, healthyDoctorResult.stdout);
  const healthyDoctor = JSON.parse(healthyDoctorResult.stdout);
  assert.equal(healthyDoctor.data.status, "ok");
  validateInstalled("doctor", healthyDoctor);
  mkdirSync(outpostHome, { recursive: true });
  const oldRegistry = `${JSON.stringify({ repos: [] }, null, 2)}\n`;
  writeFileSync(join(outpostHome, "repos.json"), oldRegistry);
  const unsupportedDoctorResult = runInstalled(["doctor", "--json"], commandEnv);
  assert.equal(unsupportedDoctorResult.status, 1);
  const unsupportedDoctor = JSON.parse(unsupportedDoctorResult.stdout);
  assert.equal(unsupportedDoctor.data.status, "unsupported");
  validateInstalled("doctor", unsupportedDoctor);
  const refusedAdd = runInstalled(
    ["repo", "add", "https://example.invalid/a.git", "--json"],
    commandEnv
  );
  assert.equal(refusedAdd.status, 1);
  assert.equal(JSON.parse(refusedAdd.stderr).error.reason, "unsupported-state");
  assert.equal(readFileSync(join(outpostHome, "repos.json"), "utf8"), oldRegistry);
  assertSuccess(runInstalled(["ui", "stop"], commandEnv), "stop outpostHome warm daemon");

  console.log("Test: installed skill install/status/remove with the real Skills CLI");
  {
    const skillHome = join(smokeRoot, "skill-home");
    const skillUserHome = join(smokeRoot, "user-home");
    mkdirSync(skillHome, { recursive: true });
    mkdirSync(skillUserHome, { recursive: true });
    // Seed a declined preference naming codex: declined agents are never
    // replayed, so the bounded fallback (`--agent universal`) must be used.
    writeFileSync(
      join(skillHome, "preferences.json"),
      JSON.stringify({
        skill: {
          choice: "declined",
          version,
          at: new Date().toISOString(),
          agents: ["codex"],
        },
      }) + "\n"
    );
    const skillEnv = {
      OUTPOST_HOME: skillHome,
      HOME: skillUserHome,
      USERPROFILE: skillUserHome,
    };
    const skillInstallResult = runInstalled(["skill", "install", "--json"], skillEnv);
    assertSuccess(skillInstallResult, "installed skill install");
    const skillInstallOutput = JSON.parse(skillInstallResult.stdout);
    validateInstalled("skill install", skillInstallOutput);
    assert.equal(skillInstallOutput.data.installed, true);
    assert.equal(skillInstallOutput.data.agents[0], "universal");
    assert.ok(!skillInstallOutput.data.agents.includes("codex"));
    assert.equal(skillInstallOutput.data.matchesBundled, true);
    const skillStatusResult = runInstalled(["skill", "status", "--json"], skillEnv);
    assertSuccess(skillStatusResult, "installed skill status");
    const skillStatusOutput = JSON.parse(skillStatusResult.stdout);
    validateInstalled("skill status", skillStatusOutput);
    assert.equal(skillStatusOutput.data.installed, true);
    assert.equal(skillStatusOutput.data.matchesBundled, true);
    const skillRemoveResult = runInstalled(["skill", "remove", "--json"], skillEnv);
    assertSuccess(skillRemoveResult, "installed skill remove");
    const skillRemoveOutput = JSON.parse(skillRemoveResult.stdout);
    validateInstalled("skill remove", skillRemoveOutput);
    assert.equal(skillRemoveOutput.data.installed, false);
    assert.deepEqual(skillRemoveOutput.data.agents, []);
    const skillStatusAfterResult = runInstalled(["skill", "status", "--json"], skillEnv);
    assertSuccess(skillStatusAfterResult, "installed skill status after remove");
    assert.equal(JSON.parse(skillStatusAfterResult.stdout).data.installed, false);
    assert.equal(existsSync(join(skillHome, ".ui")), false);
  }

  console.log("Test: installed update --check with stubbed npm");
  {
    const stubBin = join(smokeRoot, "stub-bin");
    mkdirSync(stubBin, { recursive: true });
    writeFileSync(
      join(stubBin, "fake.mjs"),
      [
        "import { appendFileSync } from 'node:fs';",
        "const args = process.argv.slice(2);",
        "appendFileSync(process.env.OUTPOST_SMOKE_STUB_RECORD, JSON.stringify(args) + '\\n');",
        "if (args[0] === 'view') { console.log(process.env.OUTPOST_SMOKE_STUB_VIEW); process.exit(0); }",
        "if (args[0] === 'root') { console.log(process.env.OUTPOST_SMOKE_STUB_ROOT); process.exit(0); }",
        "console.error('stub npm install must not run during --check'); process.exit(9);",
        "",
      ].join("\n")
    );
    if (process.platform === "win32") {
      for (const tool of ["npm", "npx"])
        writeFileSync(join(stubBin, `${tool}.cmd`), `@echo off\r\nnode "%~dp0fake.mjs" %*\r\n`);
    } else {
      for (const tool of ["npm", "npx"]) {
        const shim = join(stubBin, tool);
        writeFileSync(shim, `#!/bin/sh\nexec node "$(dirname "$0")/fake.mjs" "$@"\n`);
        chmodSync(shim, 0o755);
      }
    }
    const stubRecord = join(smokeRoot, "stub-record.ndjson");
    const updateCheckEnv = {
      OUTPOST_HOME: join(smokeRoot, "update-home"),
      PATH: `${stubBin};${process.env.PATH ?? ""}`,
      OUTPOST_SMOKE_STUB_VIEW: version,
      OUTPOST_SMOKE_STUB_ROOT: globalRootResult.stdout.trim(),
      OUTPOST_SMOKE_STUB_RECORD: stubRecord,
    };
    if (process.platform !== "win32") updateCheckEnv.PATH = `${stubBin}:${process.env.PATH ?? ""}`;
    const updateCheckResult = runInstalled(["update", "--check", "--json"], updateCheckEnv);
    assertSuccess(updateCheckResult, "installed update --check with stubbed npm");
    const updateCheckOutput = JSON.parse(updateCheckResult.stdout);
    validateInstalled("update", updateCheckOutput);
    assert.equal(updateCheckOutput.data.check, true);
    assert.equal(updateCheckOutput.data.from, version);
    assert.equal(updateCheckOutput.data.installMethod, "global-npm");
    assert.equal(updateCheckOutput.data.updateAvailable, false);
    const stubCalls = readFileSync(stubRecord, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(
      stubCalls.some((args) => args[0] === "view"),
      JSON.stringify(stubCalls)
    );
    assert.ok(
      stubCalls.some((args) => args[0] === "root"),
      JSON.stringify(stubCalls)
    );
    assert.equal(existsSync(join(smokeRoot, "update-home")), false);
  }

  console.log("Test: installed managed ticket workflow");
  verifyManagedWorkflow({ runInstalled, validateInstalled, smokeRoot });

  await verifyManagerWorkflow({
    launcher: getInstalledBinPath(),
    runInstalled,
    smokeRoot,
    installedPackage,
  });
  console.log("\nAll smoke tests passed.");
} catch (error) {
  preserveFixture = error instanceof ManagerFixtureCleanupError;
  throw error;
} finally {
  cleanup();
}

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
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
import { verifyBaseWorkflow } from "./bases-smoke.mjs";
import { verifyBorrowedLocalWorkflow } from "./borrowed-local-smoke.mjs";
import { verifyCachedBaseWorkflow } from "./cached-base-smoke.mjs";
import { verifyFreshBaseWorkflow } from "./fresh-base-smoke.mjs";
import { ManagerFixtureCleanupError, verifyManagerWorkflow } from "./manager-smoke.mjs";
import { verifyRegisterWorkflow } from "./register-smoke.mjs";
import { verifyResumeWorkflow } from "./resume-smoke.mjs";
import { verifyReuseWorkflow } from "./reuse-smoke.mjs";
import { verifyInstalledRuntime } from "./runtime-dependencies.mjs";
import { verifySettingsWorkflow } from "./settings-smoke.mjs";

const require = createRequire(import.meta.url);
const { version } = require("../package.json");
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
  assert.deepEqual(installedManifest.engines, { node: ">=24.19.0" });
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
  const createOptions = { "--ticket": ["SCHEMA-REUSE"], "--type": ["feat"], "--repo": ["id"] };
  for (const [options, expected] of [
    [createOptions, true],
    [{ ...createOptions, "--reuse-branch": ["existing/work"] }, true],
    [{ ...createOptions, "--base": ["main"], "--base-source": ["local"] }, true],
    [{ ...createOptions, "--reuse-branch": ["existing/work"], "--base": ["main"] }, false],
    [
      { ...createOptions, "--reuse-branch": ["existing/work"], "--base-source": ["fresh-remote"] },
      false,
    ],
  ]) {
    assert.equal(
      createInput({ arguments: {}, options }),
      expected,
      JSON.stringify(createInput.errors)
    );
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
    assert.ok(JSON.parse(docs.stdout).data.content.length > 100);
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
  assert.match(readFileSync(installedManPage, "utf8"), /^\.TH OUTPOST 1/m);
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
  assert.equal(
    unknownResult.stderr,
    "Unknown command: wat\nRun `outpost --help` to see available commands.\n"
  );

  console.log("Test: outpost wat --json (unknown command)");
  const unknownJsonResult = runInstalled(["wat", "--json"]);
  assert.equal(unknownJsonResult.status, 1);
  assert.equal(unknownJsonResult.stdout, "");
  assert.deepEqual(JSON.parse(unknownJsonResult.stderr), {
    ok: false,
    command: null,
    error: {
      reason: "invalid-arguments",
      retryable: false,
      action:
        "Use outpost describe <command> --json or outpost help <command> and correct the arguments.",
      code: "UNKNOWN_COMMAND",
      message: "Unknown command: wat",
    },
    exitCode: 1,
  });

  console.log("Test: installed command contract");
  const discovery = runInstalled(["describe", "create", "--json"]);
  assertSuccess(discovery, "installed describe");
  const contract = JSON.parse(discovery.stdout).data;
  assert.equal(contract.cliVersion, version);
  assert.equal(contract.contractVersion, "4.4.0");
  assert.equal(contract.network, "explicit");
  assert.ok(contract.inputSchema.properties.options.properties["--ticket"]);
  assert.ok(contract.outputSchema.anyOf.length >= 2);

  console.log("Test: duplicate --json");
  const duplicateJsonResult = runInstalled(["doctor", "--json", "--json"]);
  assert.equal(duplicateJsonResult.status, 1);
  assert.equal(duplicateJsonResult.stdout, "");
  assert.deepEqual(JSON.parse(duplicateJsonResult.stderr), {
    ok: false,
    command: "doctor",
    error: {
      reason: "invalid-arguments",
      retryable: false,
      action:
        "Use outpost describe <command> --json or outpost help <command> and correct the arguments.",
      code: "INVALID_ARGUMENT",
      message: "Usage: outpost <command> [options]\n--json may only be provided once.",
    },
    exitCode: 1,
  });

  console.log("Test: outpost create --json (missing args)");
  const createResult = runInstalled(["create", "--json"]);
  assert.equal(createResult.status, 1);
  assert.equal(createResult.stdout, "");
  const createError = JSON.parse(createResult.stderr);
  assert.equal(createError.ok, false);
  assert.equal(createError.exitCode, 1);
  assert.equal(createError.command, "create");
  assert.equal(createError.error.code, "CREATE_FAILED");
  assert.ok(createError.error.message.includes("Usage: outpost create"));
  assert.ok(createError.error.message.includes("--ticket is required."));
  assert.ok(createError.error.message.includes("--type is required."));
  assert.ok(createError.error.message.includes("At least one --repo or --tag is required."));

  console.log("Test: structured partial and doctor health results");
  const commandEnv = { OUTPOST_HOME: outpostHome };
  const uninitializedDoctorResult = runInstalled(["doctor", "--json"], commandEnv);
  assert.equal(uninitializedDoctorResult.status, 1);
  assert.equal(uninitializedDoctorResult.stderr, "");
  const uninitializedDoctor = JSON.parse(uninitializedDoctorResult.stdout);
  assert.equal(uninitializedDoctor.ok, false);
  assert.equal(uninitializedDoctor.command, "doctor");
  assert.equal(uninitializedDoctor.exitCode, 1);
  assert.equal(uninitializedDoctor.data.status, "not-initialized");
  validateInstalled("doctor", uninitializedDoctor);

  const initResult = runInstalled(["init", "--json"], commandEnv);
  assert.equal(initResult.status, 0);
  assert.equal(initResult.stderr, "");

  const healthyDoctorResult = runInstalled(["doctor", "--json"], commandEnv);
  assert.equal(healthyDoctorResult.status, 0);
  assert.equal(healthyDoctorResult.stderr, "");
  const healthyDoctor = JSON.parse(healthyDoctorResult.stdout);
  assert.equal(healthyDoctor.ok, true);
  assert.equal(healthyDoctor.command, "doctor");
  assert.equal(healthyDoctor.exitCode, 0);
  assert.equal(healthyDoctor.data.status, "ok");
  validateInstalled("doctor", healthyDoctor);

  const now = new Date(0).toISOString();
  const missingRemote = pathToFileURL(join(smokeRoot, "missing-repo")).href;
  writeFileSync(
    join(outpostHome, "repos.json"),
    `${JSON.stringify(
      {
        repos: [
          {
            id: missingRemote,
            importedAt: now,
            lastFetchedAt: now,
            managedRepoPath: join(outpostHome, "repos", "missing.git"),
            name: "repo",
            remoteName: "origin",
            remoteUrl: missingRemote,
            sourceRepoPath: join(smokeRoot, "missing-source"),
          },
        ],
      },
      null,
      2
    )}\n`
  );

  const degradedDoctorResult = runInstalled(["doctor", "--json"], commandEnv);
  assert.equal(degradedDoctorResult.status, 1);
  assert.equal(degradedDoctorResult.stderr, "");
  const degradedDoctor = JSON.parse(degradedDoctorResult.stdout);
  assert.equal(degradedDoctor.ok, false);
  assert.equal(degradedDoctor.command, "doctor");
  assert.equal(degradedDoctor.exitCode, 1);
  assert.equal(degradedDoctor.data.status, "degraded");
  assert.equal(degradedDoctor.data.missingRepoCount, 1);
  validateInstalled("doctor", degradedDoctor);

  const partialResult = runInstalled(["repo", "fetch", "--all", "--json"], commandEnv);
  assert.equal(partialResult.status, 1);
  assert.equal(partialResult.stderr, "");
  const partialOutput = JSON.parse(partialResult.stdout);
  assert.equal(partialOutput.ok, false);
  assert.equal(partialOutput.command, "repo fetch");
  assert.equal(partialOutput.exitCode, 1);
  assert.equal(partialOutput.data.failedCount, 1);
  assert.equal(partialOutput.data.results[0].fetchStatus, "failed");
  validateInstalled("repo fetch", partialOutput);

  console.log("Test: installed settings, tags, guidance and old-workspace preservation");
  verifySettingsWorkflow({ runInstalled, validateInstalled, smokeRoot });
  verifyBaseWorkflow({ runInstalled, validateInstalled, smokeRoot });
  verifyResumeWorkflow({ runInstalled, validateInstalled, smokeRoot });
  verifyReuseWorkflow({ runInstalled, validateInstalled, smokeRoot });
  verifyRegisterWorkflow({ runInstalled, validateInstalled, smokeRoot });
  verifyBorrowedLocalWorkflow({ runInstalled, validateInstalled, smokeRoot });
  verifyCachedBaseWorkflow({ runInstalled, validateInstalled, smokeRoot });
  verifyFreshBaseWorkflow({ runInstalled, validateInstalled, smokeRoot });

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

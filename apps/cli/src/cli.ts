#!/usr/bin/env node
import process from "node:process";
import { runEarly } from "./entry.js";
import { WARM_RUNTIME_ENV } from "./manager/runtime.js";
import { CLI_VERSION } from "./version.js";

delete process.env[WARM_RUNTIME_ENV];
const argv = process.argv.slice(2);
const early = await runEarly(argv, CLI_VERSION);
if (early !== undefined) process.exitCode = early;
else {
  const { runWarm } = await import("./warm-client.js");
  const warmExit = await runWarm(argv);
  if (warmExit === undefined) {
    const { runMain } = await import("./runtime.js");
    runMain(argv, CLI_VERSION);
  } else {
    process.exitCode = warmExit;
  }
}

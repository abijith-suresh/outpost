#!/usr/bin/env node
import { createRequire } from "node:module";
import process from "node:process";
import { runEarly } from "./entry.js";
import { WARM_RUNTIME_ENV } from "./manager/runtime.js";

delete process.env[WARM_RUNTIME_ENV];
const require = createRequire(import.meta.url);
const { version } = require("../package.json") as { version: string };
const argv = process.argv.slice(2);
const early = await runEarly(argv, version);
if (early !== undefined) process.exitCode = early;
else {
  const { runWarm } = await import("./warm-client.js");
  const warmExit = await runWarm(argv);
  if (warmExit !== undefined) {
    process.exitCode = warmExit;
    // The warm path must prompt exactly like the cold one, in this client
    // process: the prompt reads stdin and installs via the cold-only skill.
    // maybePromptForSkill itself returns immediately for a failed command,
    // so only load it on success; failed warm exits stay immediate.
    if (warmExit === 0) {
      const { maybePromptForSkill } = await import("./skill-prompt.js");
      const Effect = await import("effect/Effect");
      const NodeServices = await import("@effect/platform-node/NodeServices");
      await Effect.runPromise(
        maybePromptForSkill(argv, version, warmExit).pipe(Effect.provide(NodeServices.layer))
      );
    }
  } else {
    const { runMain } = await import("./runtime.js");
    runMain(argv, version);
  }
}

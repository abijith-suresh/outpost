import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { run } from "./program.js";
import { maybePromptForSkill } from "./skill-prompt.js";

export function runWithServices(argv: readonly string[], version: string): Promise<number> {
  return Effect.runPromise(run(argv, version).pipe(Effect.provide(NodeServices.layer)));
}

/** The binary entry point is the only path that may offer the first-run prompt. */
export function runMain(argv: readonly string[], version: string): void {
  NodeRuntime.runMain(
    run(argv, version).pipe(
      Effect.tap((exitCode) =>
        Effect.sync(() => {
          process.exitCode = exitCode;
        })
      ),
      Effect.tap((exitCode) => maybePromptForSkill(argv, version, exitCode)),
      Effect.provide(NodeServices.layer)
    )
  );
}

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { run } from "./program.js";
export function runMain(argv: readonly string[], version: string): void {
  NodeRuntime.runMain(
    run(argv, version).pipe(
      Effect.tap((exitCode) =>
        Effect.sync(() => {
          process.exitCode = exitCode;
        })
      ),
      Effect.provide(NodeServices.layer)
    )
  );
}

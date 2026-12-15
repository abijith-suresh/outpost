import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { type CommandSpec, formatCommandUsageLine, parseCommandInput } from "./command-spec.js";
import { runDescribe } from "./commands/describe.js";
import { domainDetails, formatFailure, reasonDetails } from "./error-reasons.js";
import { printCommandOutput } from "./renderer.js";

export function runDiscovery(
  spec: CommandSpec,
  args: readonly string[],
  version: string,
  asJson: boolean
): Promise<number> {
  const command = Effect.try({
    try: () => parseCommandInput(spec, args),
    catch: () => ({
      ...reasonDetails("invalid-arguments"),
      message: formatCommandUsageLine(spec),
    }),
  }).pipe(Effect.andThen(runDescribe(args, version)));
  return Effect.runPromise(
    command.pipe(
      Effect.matchEffect({
        onFailure: (error) =>
          Console.error(
            formatFailure("describe", spec.failure, domainDetails(error), error.message, asJson)
          ).pipe(Effect.as(1)),
        onSuccess: (output) => printCommandOutput(output, asJson).pipe(Effect.as(0)),
      }),
      Effect.provide(NodeFileSystem.layer)
    )
  );
}

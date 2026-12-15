import { runEarly } from "./entry.js";
import { CLI_VERSION } from "./version.js";

export async function runCli(argv: readonly string[]): Promise<number> {
  const early = await runEarly(argv, CLI_VERSION);
  if (early !== undefined) return early;
  const { runWithServices } = await import("./runtime.js");
  return runWithServices(argv, CLI_VERSION);
}

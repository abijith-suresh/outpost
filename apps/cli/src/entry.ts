import { commandTokens, findCommandPrefix } from "./command-spec.js";
import { resolveEarlyOutput } from "./early-output.js";

/** Only process-boundary output happens here; state and discovery workflows still use Effect. */
export async function runEarly(
  argv: readonly string[],
  version: string
): Promise<number | undefined> {
  const early = resolveEarlyOutput(argv, version);
  if (early) {
    // Match Console's process boundary and preserve programmatic console capture.
    console[early.stream](early.text);
    return early.exitCode;
  }
  const tokens = commandTokens(argv);
  const spec = findCommandPrefix(tokens);
  const args = tokens.slice(spec?.path.length ?? 0);
  if (spec?.path[0] === "ui") {
    const { runUi } = await import("./manager/ui.js");
    return runUi(spec, args, argv.includes("--json"));
  }
  if (tokens[0] === "manage") {
    // Removed before 1.0: the foreground manager became `outpost ui`, which returns promptly.
    console.error(
      "outpost manage was replaced by outpost ui. Run outpost ui or outpost ui --open."
    );
    return 1;
  }
  if (spec?.path[0] === "describe") {
    const { runDiscovery } = await import("./discovery-runtime.js");
    return runDiscovery(spec, args, version, argv.includes("--json"));
  }
  return undefined;
}

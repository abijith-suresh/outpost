import {
  commandTokens,
  findCommand,
  findCommandPrefix,
  formatCommandDetail,
  formatHelpText,
} from "./command-spec.js";
import { formatFailure, reasonDetails } from "./error-reasons.js";

export type EarlyOutput = { stream: "log" | "error"; text: string; exitCode: 0 | 1 };

const invalid = (
  argv: readonly string[],
  command: string | null,
  message: string
): EarlyOutput => ({
  stream: "error",
  exitCode: 1,
  text: formatFailure(
    command,
    "INVALID_ARGUMENT",
    reasonDetails("invalid-arguments"),
    message,
    argv.includes("--json")
  ),
});

/** Pure process prelude shared by the executable, import-safe API and Effect program. */
export function resolveEarlyOutput(
  argv: readonly string[],
  version: string
): EarlyOutput | undefined {
  const positional = commandTokens(argv);
  const duplicate = ["--json", "--help", "--version"].find(
    (option) => argv.filter((arg) => arg === option).length > 1
  );
  if (duplicate)
    return invalid(
      argv,
      findCommandPrefix(positional)?.path.join(" ") ?? null,
      `Usage: outpost <command> [options]\n${duplicate} may only be provided once.`
    );
  if (argv.includes("--help")) {
    const spec = findCommandPrefix(positional[0] === "help" ? positional.slice(1) : positional);
    return {
      stream: "log",
      text: spec ? formatCommandDetail(spec) : formatHelpText(version),
      exitCode: 0,
    };
  }
  if (argv.includes("--version")) return { stream: "log", text: version, exitCode: 0 };
  if (positional.length === 0 || (positional[0] === "help" && positional.length === 1)) {
    return { stream: "log", text: formatHelpText(version), exitCode: 0 };
  }
  if (positional[0] === "help") {
    const spec = findCommand(positional.slice(1));
    if (spec) return { stream: "log", text: formatCommandDetail(spec), exitCode: 0 };
    return invalid(argv, "help", `Unknown command: ${positional.slice(1).join(" ")}`);
  }
  return undefined;
}

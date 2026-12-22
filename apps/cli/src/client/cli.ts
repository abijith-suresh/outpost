#!/usr/bin/env node
import { type OutpostFailure, RECOVERY } from "../protocol.js";
import { version } from "../shared/runtime.js";
import { find, help, invalid, parse } from "./commands.js";
import { daemonFailure } from "./connect.js";

const argv = process.argv.slice(2);
const json = argv.includes("--json");
let command: string | null = null;

// A reader such as head can close the pipe early.
for (const stream of [process.stdout, process.stderr])
  stream.on("error", (error: NodeJS.ErrnoException) =>
    process.exit(error.code === "EPIPE" ? process.exitCode : 1)
  );

async function main() {
  const flags = ["--help", "--version", "--json"];
  for (const flag of flags)
    if (argv.indexOf(flag) !== argv.lastIndexOf(flag)) invalid(`Pass ${flag} only once.`);
  if (argv.includes("--version")) return version;
  const tokens = argv.filter((t) => !flags.includes(t));
  if (!tokens.length) return help();
  const spec = find(tokens, true);
  command = spec.name;
  if (argv.includes("--help") && command !== "help") return help(spec);
  if (json && spec.json === false)
    invalid(
      `outpost ${command} does not support --json.`,
      `Run outpost ${command} without --json.`
    );
  const args = parse(spec, tokens.slice(command.split(" ").length));
  if (command !== "daemon run") {
    // Exiting closes the socket, interrupting even a queued operation.
    process.once("SIGINT", () => process.exit(130));
    process.once("SIGTERM", () => process.exit(143));
  }
  const { ok = true, data, text } = await spec.run(args);
  if (!ok) process.exitCode = 1;
  return json ? JSON.stringify({ ok, command, data }) : text;
}

try {
  const text = await main();
  if (text) process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
} catch (cause) {
  const error = cause instanceof Error ? daemonFailure(cause) : { ...(cause as OutpostFailure) };
  // Only this client knows which command was meant.
  if (error.reason === "invalid-arguments" && error.action === RECOVERY["invalid-arguments"][1])
    error.action = command ? `Run outpost help ${command}.` : "Run outpost help to list commands.";
  process.stderr.write(
    (json ? JSON.stringify({ ok: false, command, error }) : `${error.message}\n${error.action}`) +
      "\n"
  );
  process.exitCode = 1;
}

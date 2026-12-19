import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const {
  data: { commands },
} = JSON.parse(
  execFileSync(process.execPath, ["dist/cli.js", "describe", "--json"], { encoding: "utf8" })
);
const reference = "skills/outpost/references/commands.md";
const lines = [
  "# Command reference",
  "",
  "Generated from the command registry with `npm run docs:generate`.",
  "",
  "Use `--json` where shown. Errors include a stable `reason`, a message, `retryable` and a suggested action.",
  "",
];
for (const { name, usage, description, options } of commands) {
  lines.push(`## ${name}`, "", `\`outpost ${usage}\``, "", description, "");
  for (const [flag, option] of Object.entries(options ?? {}))
    lines.push(`- \`--${flag}\` ${option.description}${option.repeatable ? " (repeatable)" : ""}`);
  if (options) lines.push("");
}
const content = lines.join("\n");
if (process.argv.includes("--check")) {
  if (readFileSync(reference, "utf8") !== content)
    throw new Error("Run npm run docs:generate in apps/cli.");
} else writeFileSync(reference, content);

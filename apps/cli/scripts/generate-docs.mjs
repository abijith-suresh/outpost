import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ALL_COMMANDS, CONTRACT_VERSION, formatCommandDetail } from "../dist/command-spec.js";
import { describeCommand } from "../dist/machine-contract.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const check = process.argv.includes("--check");
// With --check, also rewrite the prose outputs (command reference, man page).
const writeProse = process.argv.includes("--write-prose");
const require = createRequire(import.meta.url);
const biome = require.resolve("@biomejs/biome/bin/biome");
const artifacts = new Map();
const slug = (spec) => spec.path.join("-");
const roff = (text) =>
  text
    .replaceAll("\\", "\\e")
    .replaceAll("-", "\\-")
    .split("\n")
    .map((line) => (/^[.']/.test(line) ? `\\&${line}` : line))
    .join("\n");
let reference =
  "# Command reference\n\nGenerated from the command registry. Edit the registry, then run `npm run docs:generate`.\n\nInput schemas describe normalized `{ arguments, options }`; named values are arrays.\nHelp, version and the ui commands remain text. Other listed commands support opt-in `--json`.\n\n";
let man =
  '.\\" Generated from the command registry; run npm run docs:generate.\n.TH OUTPOST 1\n.SH NAME\noutpost \\- create multi-repository Git ticket workspaces\n.SH SYNOPSIS\n.B outpost\ncommand [options]\n.SH DESCRIPTION\nOutpost is a local wrapper for system Git, operated by coding agents. It registers repositories by remote URL, keeps one Outpost-owned bare store per repository, and creates ticket folders holding one new branch and worktree per repository. Every online create fetches the latest base; dry runs never fetch or write.\n.SH COMMANDS\n';
const schemas = [];
for (const spec of ALL_COMMANDS) {
  const detail = describeCommand(spec);
  reference += `## ${spec.path.join(" ")}\n\n\`\`\`text\n${formatCommandDetail(spec)}\n\`\`\`\n\nNetwork: ${detail.network}.\nSide effects: ${detail.sideEffects.join(", ") || "none"}.\n\n`;
  man += `.SS ${roff(spec.path.join(" "))}\n.nf\n${roff(formatCommandDetail(spec))}\n.fi\nNetwork: ${detail.network}.\n`;
  for (const kind of ["input", "output"]) {
    const schema = detail[`${kind}Schema`];
    if (!schema) continue;
    const name = `${slug(spec)}.${kind}.json`;
    artifacts.set(
      `schemas/${name}`,
      JSON.stringify(
        { $schema: "https://json-schema.org/draft/2020-12/schema", ...schema },
        null,
        2
      ) + "\n"
    );
    schemas.push({ command: spec.path.join(" "), kind, path: name });
  }
}
reference +=
  "## Exit and recovery contract\n\nSuccess uses stdout and exit 0. A not-ready `status`, a blocked or partial `remove`, an unhealthy `doctor` and a refused or failed `update` use stdout with `ok: false`, `data` and exit 1 (`update --check` still exits 0 unless the lookup fails, and a failed skill refresh after a successful update is a warning with exit 0). Errors without results use stderr and exit 1, with `code`, `reason`, `retryable` and `action`. See [recovery](recovery.md) before retrying.\n";
man +=
  ".SH GLOBAL OPTIONS\n\\-\\-json opts into JSON. Help and version remain text. Duplicate global options fail before help/version short circuits.\n.SH SAFETY\nRegistration never clones or fetches and stores no credentials. Create checks every repository and fetches every base before the first worktree; a failed fetch is an error, never a silent fallback to cached refs, and \\-\\-offline uses only cached refs. New branches never track their base and Outpost never pushes. Remove refuses uncommitted, untracked or ignored files and a modified AGENTS.md unless \\-\\-force is passed after the user approves; it never touches locked or foreign worktrees and never deletes a ticket folder recursively. A ticket branch is deleted only when its exact tip is contained in a base branch fetched by that removal, or when \\-\\-discard\\-branch approves that exact tip; other branches are kept and stay recorded. State from earlier releases is refused and left untouched.\n.SH EXIT STATUS\n0 means success. 1 means an error on stderr, or a not-ready, blocked, partial or unhealthy result on stdout. Inspect structured results before retrying.\n.SH ENVIRONMENT\nOUTPOST_HOME selects the state home, default ~/.outpost. OUTPOST_GIT_TIMEOUT_MS sets the Git timeout in milliseconds. OUTPOST_NO_SKILL_PROMPT=1 (or true/yes) suppresses the first-run agent skill prompt.\n.SH OFFLINE GUIDANCE\nUse outpost docs, outpost docs recovery, outpost skill show, or outpost skill path \\-\\-json.\n";
artifacts.set("skills/outpost/references/commands.md", reference);
artifacts.set("man/outpost.1", man);
artifacts.set(
  "schemas/index.json",
  JSON.stringify({ contractVersion: CONTRACT_VERSION, schemas }, null, 2) + "\n"
);
// Hash the exact formatted bytes that ship; the compiled map binds each command
// to the generator's intended schema without runtime schema compilation.
const formatArtifact = (relative, raw) =>
  relative.endsWith(".json") || relative.endsWith(".ts")
    ? execFileSync(
        process.execPath,
        [biome, "format", `--stdin-file-path=${join(root, relative)}`],
        { input: raw, encoding: "utf8" }
      )
    : raw;
const formatted = new Map(
  [...artifacts].map(([relative, raw]) => [relative, formatArtifact(relative, raw)])
);
const digests = Object.fromEntries(
  [...formatted]
    .filter(([relative]) => relative.startsWith("schemas/") && relative.endsWith(".output.json"))
    .map(([relative, content]) => [
      relative.slice("schemas/".length),
      createHash("sha256").update(content).digest("hex"),
    ])
);
const integrityPath = "src/schema-integrity.ts";
formatted.set(
  integrityPath,
  formatArtifact(
    integrityPath,
    "// Generated by scripts/generate-docs.mjs. Do not edit.\n" +
      "// Detects changed/stale individual assets relative to compiled package code; not package authenticity.\n" +
      `export const SCHEMA_ASSET_SHA256: Readonly<Record<string, string>> = ${JSON.stringify(digests, null, 2)};\n`
  )
);
let failed = false;
for (const [relative, content] of formatted) {
  const file = join(root, relative);
  // Machine-readable schemas, their index and the digest map are checked, never
  // repaired. Prose is only ever regenerated from the registry, never checked.
  const prose = !relative.startsWith("schemas/") && relative !== integrityPath;
  if (check && !prose) {
    if (!existsSync(file) || readFileSync(file, "utf8") !== content) {
      process.stderr.write(`Generated artifact drift: ${relative}\n`);
      failed = true;
    }
  } else if (!check || writeProse) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}
// Stale schema files can otherwise silently describe commands no longer registered.
for (const file of existsSync(join(root, "schemas")) ? readdirSync(join(root, "schemas")) : []) {
  if (!artifacts.has(`schemas/${file}`)) {
    process.stderr.write(`Unexpected schema artifact: schemas/${file}\n`);
    failed = true;
  }
}
if (failed) {
  process.stderr.write("Run npm run docs:generate and remove obsolete artifacts.\n");
  process.exitCode = 1;
}

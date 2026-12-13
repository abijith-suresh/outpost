import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { asOutpostError } from "./outpost-error.js";
import type { Manifest } from "./workspace-manifest.js";

export const AGENTS_MARKER_PREFIX = "<!-- outpost:workspace-agents sha256=";
const MARKER = /^<!-- outpost:workspace-agents sha256=([a-f0-9]{64}) -->\r?\n/;

export type AgentsManifest = Pick<Manifest, "ticket" | "branch"> & {
  members: ReadonlyArray<{ id: string; base: string; baseCommit?: string }>;
};

function sha256(content: string) {
  return createHash("sha256").update(content).digest("hex");
}

/** Factual per-workspace guidance with an ownership marker over its exact body. */
export function renderAgentsMarkdown(manifest: AgentsManifest, extraInstructions: string) {
  const members = manifest.members.map((member) =>
    [
      `### ${member.id}`,
      "",
      "```",
      `    worktree: ${JSON.stringify(`./${member.id}`)}`,
      `    branch: ${JSON.stringify(manifest.branch)}`,
      `    base: ${JSON.stringify(`origin/${member.base}`)}`,
      `    baseCommit: ${member.baseCommit ? JSON.stringify(member.baseCommit) : "resolved at creation"}`,
      "```",
    ].join("\n")
  );
  let body = [
    "# Outpost Workspace",
    "",
    "This directory holds one ticket workspace. It is not a Git repository.",
    "",
    "## Working Rules",
    "",
    "- Each listed child directory is an independent Git worktree.",
    "- Run Git, build, test and commit commands inside the relevant worktree.",
    "- Read that worktree's own AGENTS.md, if present, before modifying it.",
    "- Work on the listed branch. Outpost never pushes; push when the work is ready.",
    "- Run `outpost status <ticket> --json` to check members before resuming work.",
    "- Outpost generated this file and records its content hash. Do not edit it.",
    "",
    "## Workspace",
    "",
    "```",
    `    ticket: ${JSON.stringify(manifest.ticket)}`,
    `    branch: ${JSON.stringify(manifest.branch)}`,
    "```",
    "",
    "## Repositories",
    "",
    members.join("\n\n"),
    "",
  ].join("\n");
  if (extraInstructions) {
    body += `\n## Additional Instructions\n\n${extraInstructions}`;
    if (!body.endsWith("\n")) body += "\n";
  }
  return `${AGENTS_MARKER_PREFIX}${sha256(body)} -->\n${body}`;
}

export type AgentsState = "missing" | "generated" | "modified";

export function agentsPath(workspaceDir: string) {
  return Effect.map(Path.Path, (path) => path.join(workspaceDir, "AGENTS.md"));
}

/** Generated means the marker matches the body exactly; anything else is user content. */
export function inspectAgents(workspaceDir: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* agentsPath(workspaceDir);
    if (!(yield* fs.exists(file))) return "missing" as AgentsState;
    const content = yield* fs.readFileString(file);
    const hash = MARKER.exec(content)?.[1];
    const body = content.slice(content.indexOf("\n") + 1);
    return (hash !== undefined && hash === sha256(body) ? "generated" : "modified") as AgentsState;
  }).pipe(Effect.mapError(asOutpostError("invalid-state")));
}

export function writeAgents(workspaceDir: string, content: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(yield* agentsPath(workspaceDir), content, { flag: "wx" });
  }).pipe(Effect.mapError(asOutpostError()));
}

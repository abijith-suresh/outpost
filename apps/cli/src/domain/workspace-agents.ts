import { createHash } from "node:crypto";
import path from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { AgentsState } from "../protocol.js";
import { asOutpostError } from "./outpost-error.js";
import type { Manifest } from "./workspace-manifest.js";

const AGENTS_MARKER_PREFIX = "<!-- outpost:workspace-agents sha256=";
const MARKER = /^<!-- outpost:workspace-agents sha256=([a-f0-9]{64}) -->\r?\n/;

type AgentsManifest = Pick<Manifest, "ticket" | "branch"> & {
  /** A null base is a preview's unknown default branch. */
  members: ReadonlyArray<{ id: string; base: string | null; baseCommit?: string }>;
};

function sha256(content: string) {
  return createHash("sha256").update(content).digest("hex");
}

export function renderAgentsMarkdown(manifest: AgentsManifest, guidance: string) {
  const members = manifest.members.map((member) =>
    [
      `### ${member.id}`,
      "",
      "```",
      `    worktree: ${JSON.stringify(`./${member.id}`)}`,
      `    branch: ${JSON.stringify(manifest.branch)}`,
      `    base: ${member.base === null ? "the remote's default branch" : JSON.stringify(`origin/${member.base}`)}`,
      ...(member.baseCommit ? [`    baseCommit: ${JSON.stringify(member.baseCommit)}`] : []),
      "```",
    ].join("\n")
  );
  let body = [
    "# Outpost Workspace",
    "",
    `This directory holds the ${manifest.ticket} workspace. It is not a Git repository.`,
    "",
    "## Working Rules",
    "",
    "- Each listed child directory is an independent Git worktree.",
    "- Run Git, build, test and commit commands inside the relevant worktree.",
    "- Read that worktree's own AGENTS.md, if present, before modifying it.",
    "- Work on the listed branch. Outpost never pushes; push when the work is ready.",
    `- Run \`outpost status ${manifest.ticket} --json\` to check the worktrees before resuming work.`,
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
  if (guidance) {
    body += `\n## Guidance\n\n${guidance}`;
    if (!body.endsWith("\n")) body += "\n";
  }
  return `${AGENTS_MARKER_PREFIX}${sha256(body)} -->\n${body}`;
}

export function agentsPath(workspaceDir: string) {
  return path.join(workspaceDir, "AGENTS.md");
}

export function inspectAgents(workspaceDir: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = agentsPath(workspaceDir);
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
    yield* fs.writeFileString(agentsPath(workspaceDir), content, { flag: "wx" });
  }).pipe(Effect.mapError(asOutpostError()));
}

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { inspectAgents, renderAgentsMarkdown } from "../src/domain/workspace-agents.ts";
import { createTempDir, path, writeFileSync } from "./helpers.ts";

const manifest = {
  ticket: "TCK-1",
  branch: "feat/TCK-1",
  members: [{ id: "api", base: "main", baseCommit: "a".repeat(40) }],
};
const inspect = (dir: string) =>
  Effect.runPromise(inspectAgents(dir).pipe(Effect.provide(NodeServices.layer)));

describe("workspace AGENTS.md", () => {
  it("renders factual member layout with a marker over the exact body", () => {
    const content = renderAgentsMarkdown(manifest, "Run the linters.\n");
    expect(content).toMatch(/^<!-- outpost:workspace-agents sha256=[a-f0-9]{64} -->\n/);
    expect(content).toContain("This directory holds the TCK-1 workspace.");
    expect(content).toContain('worktree: "./api"');
    expect(content).toContain('base: "origin/main"');
    expect(content).toContain(`baseCommit: "${"a".repeat(40)}"`);
    expect(content.endsWith("Run the linters.\n")).toBe(true);
    expect(content).toContain("## Guidance\n\nRun the linters.");
    expect(content).toContain("`outpost status TCK-1 --json`");
    expect(renderAgentsMarkdown(manifest, "")).not.toContain("## Guidance");
  });

  it("classifies generated, modified and missing files", async () => {
    const dir = createTempDir();
    expect(await inspect(dir)).toBe("missing");
    const content = renderAgentsMarkdown(manifest, "");
    writeFileSync(path.join(dir, "AGENTS.md"), content);
    expect(await inspect(dir)).toBe("generated");
    writeFileSync(path.join(dir, "AGENTS.md"), `${content}edit\n`);
    expect(await inspect(dir)).toBe("modified");
    writeFileSync(path.join(dir, "AGENTS.md"), "# Mine\n");
    expect(await inspect(dir)).toBe("modified");
  });
});

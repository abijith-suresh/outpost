import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import {
  AGENTS_MARKER_PREFIX,
  inspectAgents,
  renderAgentsMarkdown,
} from "../src/workspace-agents.ts";
import { createTempDir, path, setupAfterEach, writeFileSync } from "./helpers.ts";

setupAfterEach();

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
    expect(content.startsWith(AGENTS_MARKER_PREFIX)).toBe(true);
    expect(content).toContain('worktree: "./api"');
    expect(content).toContain('base: "origin/main"');
    expect(content).toContain(`baseCommit: "${"a".repeat(40)}"`);
    expect(content.endsWith("Run the linters.\n")).toBe(true);
    expect(renderAgentsMarkdown(manifest, "")).not.toContain("Additional Instructions");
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

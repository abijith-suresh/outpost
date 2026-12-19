import { NodeServices } from "@effect/platform-node";
import { Effect, Exit } from "effect";
import { describe, expect, it } from "vitest";

import {
  getCanonicalPortablePathKey,
  validateWorktreeGuidancePath,
} from "../src/domain/path-safety.ts";
import { os, path } from "./helpers.ts";

describe("path safety", () => {
  it("normalizes case and trailing Windows-aliased characters", async () => {
    const upper = await Effect.runPromise(
      getCanonicalPortablePathKey("/tmp/repos/Group/Repo.git").pipe(
        Effect.provide(NodeServices.layer)
      )
    );
    const lowerAliased = await Effect.runPromise(
      getCanonicalPortablePathKey("/tmp/repos/group/repo.git. ").pipe(
        Effect.provide(NodeServices.layer)
      )
    );

    expect(upper).toBe(lowerAliased);
  });

  it("reserves the generated workspace AGENTS.md path", async () => {
    const workspace = path.join(os.tmpdir(), "outpost-guidance-test");
    const run = (worktree: string) =>
      Effect.runPromise(
        Effect.exit(validateWorktreeGuidancePath(workspace, worktree)).pipe(
          Effect.provide(NodeServices.layer)
        )
      );

    const collision = await run(path.join(workspace, "agents.md"));
    expect(Exit.isFailure(collision)).toBe(true);
    if (Exit.isFailure(collision)) {
      expect(collision.cause.toString()).toContain(
        "collides with reserved generated path AGENTS.md"
      );
    }
    expect(Exit.isSuccess(await run(path.join(workspace, "svc")))).toBe(true);
  });
});

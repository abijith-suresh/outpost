import * as Effect from "effect/Effect";
import { loadState } from "../config.js";
import type { Data, Input, ListedWorkspace } from "../protocol.js";
import { listManifests, workspacePath } from "../workspace-manifest.js";

export function listWorkspaces(_input: Input<"list">) {
  return Effect.gen(function* () {
    const { home } = yield* loadState();
    const workspaces: ListedWorkspace[] = [];
    for (const entry of yield* listManifests(home)) {
      const { ticket } = entry;
      if ("error" in entry) {
        workspaces.push({ ticket, state: "invalid", ...entry.error });
        continue;
      }
      const { branch, createdAt, members } = entry.manifest;
      workspaces.push({
        ticket,
        state: "recorded",
        path: yield* workspacePath(entry.manifest),
        branch,
        createdAt,
        members: members.map(({ id, state, base }) => ({ id, state, base })),
      });
    }
    return { workspaces } satisfies Data<"list">;
  });
}

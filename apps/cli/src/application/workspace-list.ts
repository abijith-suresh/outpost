import * as Effect from "effect/Effect";
import type * as Path from "effect/Path";
import { loadState } from "../config.js";
import type { ResultData } from "../result-schemas.js";
import { listManifests, workspacePath } from "../workspace-manifest.js";

type ListedWorkspace = ResultData["list"]["workspaces"][number];

/** Cheap listing from recorded manifests. Run status for live Git state. */
export function listWorkspaces() {
  return Effect.gen(function* () {
    const state = yield* loadState();
    const entries = yield* listManifests(state.home);
    return {
      workspaces: yield* Effect.forEach(
        entries,
        (entry): Effect.Effect<ListedWorkspace, never, Path.Path> =>
          "manifest" in entry
            ? workspacePath(entry.manifest).pipe(
                Effect.map((path) => ({
                  ticket: entry.ticket,
                  state: "recorded" as const,
                  path,
                  branch: entry.manifest.branch,
                  createdAt: entry.manifest.createdAt,
                  members: entry.manifest.members.map((member) => ({
                    id: member.id,
                    state: member.state,
                  })),
                }))
              )
            : Effect.succeed({
                ticket: entry.ticket,
                state: "invalid" as const,
                reason: entry.error.reason,
                message: entry.error.message,
              })
      ),
    };
  });
}

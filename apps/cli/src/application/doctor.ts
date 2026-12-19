import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { homePaths, loadState, resolveOutpostHome } from "../config.js";
import { git } from "../git.js";
import { inspectHomeLock } from "../mutation-lock.js";
import type { Data, Input } from "../protocol.js";
import { inspectStore, storePath } from "../repository-store.js";
import { listManifests } from "../workspace-manifest.js";
import { invocationCwd } from "./context.js";

export function runDoctor(_input: Input<"doctor">) {
  return Effect.gen(function* () {
    const home = yield* resolveOutpostHome();
    const base = {
      ...(yield* homePaths(home)),
      git: yield* git(yield* invocationCwd, ["--version"]).pipe(
        Effect.map((version) => version.trim()),
        Effect.orElseSucceed(() => null)
      ),
      lock: yield* inspectHomeLock(home),
    };
    const loaded = yield* loadState(home).pipe(Effect.result);
    if (Result.isFailure(loaded)) {
      const { reason, message } = loaded.failure;
      const problem =
        reason === "unsupported-state" || reason === "invalid-arguments" ? reason : "invalid-state";
      return {
        ...base,
        status: problem === "unsupported-state" ? "unsupported" : "error",
        initialized: true,
        problems: [{ reason: problem, message }],
        repositories: [],
        workspaces: [],
      } satisfies Data<"doctor">;
    }
    const state = loaded.success;
    const repositories = yield* Effect.forEach(
      state.registry.repositories,
      (repo) =>
        Effect.gen(function* () {
          const store = yield* storePath(home, repo.id);
          const result = yield* inspectStore(home, repo).pipe(Effect.result);
          return Result.isSuccess(result)
            ? { id: repo.id, store, state: result.success }
            : { id: repo.id, store, state: "invalid" as const, message: result.failure.message };
        }),
      { concurrency: 4 }
    );
    const workspaces = (yield* listManifests(home)).flatMap((entry) =>
      "error" in entry ? [{ ticket: entry.ticket, ...entry.error }] : []
    );
    const problems: Data<"doctor">["problems"][number][] = [];
    if (!base.git)
      problems.push({ reason: "invalid-state", message: "System Git is not available." });
    for (const repo of repositories)
      if (repo.state === "invalid")
        problems.push({ reason: "invalid-state", message: repo.message });
    for (const { reason, message } of workspaces) problems.push({ reason, message });
    return {
      ...base,
      status: problems.length ? "degraded" : "ok",
      initialized: state.initialized,
      worktreesRoot: state.config.worktreesRoot,
      problems,
      repositories,
      workspaces,
    } satisfies Data<"doctor">;
  });
}

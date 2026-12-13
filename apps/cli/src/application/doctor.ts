import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { homePaths, loadState, resolveOutpostHome } from "../config.js";
import { gitResult } from "../git.js";
import { inspectHomeLock } from "../mutation-lock.js";
import { inspectStore, storePath } from "../repository-store.js";
import { listManifests } from "../workspace-manifest.js";
import { invocationCwd } from "./context.js";

/** Read-only health report. Unhealthy results are data with exit status 1, never repairs. */
export function runDoctor() {
  return Effect.gen(function* () {
    const home = yield* resolveOutpostHome();
    const paths = yield* homePaths(home);
    const cwd = yield* invocationCwd;
    const version = yield* gitResult(cwd, ["--version"]).pipe(Effect.option);
    const gitVersion =
      Option.isSome(version) && version.value.exitCode === 0 ? version.value.stdout.trim() : null;
    const lock = yield* inspectHomeLock(home);
    const loaded = yield* loadState(home).pipe(Effect.result);
    const base = {
      home,
      configFile: paths.configFile,
      registryFile: paths.registryFile,
      git: gitVersion,
      lock,
    };
    if (Result.isFailure(loaded))
      return {
        ...base,
        status:
          loaded.failure.reason === "unsupported-state"
            ? ("unsupported" as const)
            : ("error" as const),
        initialized: true,
        problems: [
          { reason: loaded.failure.reason ?? "invalid-state", message: loaded.failure.message },
        ],
        repositories: [],
        workspaces: [],
      };
    const state = loaded.success;
    const repositories = yield* Effect.forEach(state.registry.repositories, (repo) =>
      Effect.gen(function* () {
        const path = yield* storePath(home, repo.id);
        const inspected = yield* inspectStore(home, repo).pipe(Effect.result);
        return Result.isSuccess(inspected)
          ? { id: repo.id, store: path, state: inspected.success }
          : {
              id: repo.id,
              store: path,
              state: "invalid" as const,
              message: inspected.failure.message,
            };
      })
    );
    const entries = yield* listManifests(home);
    const workspaces = entries.flatMap((entry) =>
      "error" in entry ? [{ ticket: entry.ticket, ...entry.error }] : []
    );
    const problems = [
      ...(gitVersion ? [] : [{ reason: "invalid-state", message: "System Git is not available." }]),
      ...repositories
        .filter((repo) => repo.state === "invalid")
        .map((repo) => ({ reason: "invalid-state", message: repo.message as string })),
      ...workspaces.map((workspace) => ({ reason: workspace.reason, message: workspace.message })),
    ];
    return {
      ...base,
      status: problems.length > 0 ? ("degraded" as const) : ("ok" as const),
      initialized: state.initialized,
      worktreesRoot: state.config.worktreesRoot,
      problems,
      repositories,
      workspaces,
    };
  });
}

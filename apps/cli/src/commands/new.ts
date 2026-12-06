import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import {
  CreateError,
  checkEarlyManifestConflict,
  createResolvedWorkspace,
  validateBranchName,
  validateCreateArgs,
} from "../application/workspace-create.js";
import { formatCommandDetail, parseCommandInput, requireCommand } from "../command-spec.js";
import { loadRepoRegistry, resolveOutpostHome } from "../config.js";
import { domainDetails, reasonDetails } from "../error-details.js";
import type { CommandOutput } from "../types.js";
import * as NewSelector from "./new-selector.js";

const DEFAULT_BRANCH_TYPE = "feat";

function newUsage(): string {
  return formatCommandDetail(requireCommand(["new"]))
    .split("\n\n")[0]
    .replace("Usage:\n  ", "Usage: ")
    .replace(" [--json]", "");
}

function newUsageError(details?: string): CreateError {
  const usage = newUsage();
  return new CreateError({
    ...reasonDetails("invalid-arguments"),
    message: details ? `${usage}\n${details}` : usage,
  });
}

type NewArgsInput = {
  ticket: string;
  type: string;
  repoIds: ReadonlyArray<string>;
  base?: string;
  dryRun: boolean;
};

function parseNewArgsInput(
  args: ReadonlyArray<string>,
  interactive: boolean
): Effect.Effect<NewArgsInput, CreateError> {
  return Effect.try({
    try: () => {
      const parsed = parseCommandInput(requireCommand(["new"]), args, interactive);
      const value = (name: string): string | undefined => {
        const option = parsed.options[name];
        return Array.isArray(option) ? option[0] : undefined;
      };
      const repoOption = parsed.options["--repo"];
      const repoIds: readonly string[] = Array.isArray(repoOption) ? repoOption : [];
      if (new Set(repoIds).size !== repoIds.length) {
        throw new Error(
          `--repo may not be repeated with the same id: ${repoIds.find((id, index) => repoIds.indexOf(id) !== index)}.`
        );
      }
      return {
        ticket: parsed.arguments.ticket[0] as string,
        type: value("--type") ?? DEFAULT_BRANCH_TYPE,
        repoIds,
        base: value("--base"),
        dryRun: parsed.options["--dry-run"] === true,
      };
    },
    catch: (error) => newUsageError(error instanceof Error ? error.message : String(error)),
  });
}

export function runNew(
  args: ReadonlyArray<string>,
  options: { interactive: boolean }
): Effect.Effect<
  CommandOutput<"new">,
  CreateError,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  return Effect.gen(function* () {
    const parsedArgs = yield* parseNewArgsInput(args, options.interactive);

    yield* validateCreateArgs({
      ticket: parsedArgs.ticket,
      type: parsedArgs.type,
      repoIds: parsedArgs.repoIds,
      base: parsedArgs.base,
      baseSource: "cached-remote",
      dryRun: parsedArgs.dryRun,
    });
    yield* validateBranchName(`${parsedArgs.type}/${parsedArgs.ticket}`);

    if (parsedArgs.repoIds.some((id) => id.startsWith("local:"))) {
      return yield* Effect.fail(
        newUsageError(
          "Registered local clones (local:<id>) are not supported by `outpost new`. Use `outpost create` with `--base-source` for registered local clones."
        )
      );
    }

    const outpostHome = yield* resolveOutpostHome();
    yield* checkEarlyManifestConflict(outpostHome, parsedArgs.ticket);

    let repoIds = parsedArgs.repoIds;
    if (repoIds.length === 0) {
      if (!options.interactive) {
        return yield* Effect.fail(
          newUsageError(
            "At least one --repo is required in non-interactive mode. Pass --repo <id> or run interactively to select repositories."
          )
        );
      }

      const registry = yield* loadRepoRegistry(outpostHome).pipe(
        Effect.mapError(
          (error) => new CreateError({ message: error.message, ...domainDetails(error) })
        )
      );
      const availableRepos = registry.repos.map((repo) => ({
        id: repo.id,
        name: repo.name,
      }));

      if (availableRepos.length === 0) {
        return yield* Effect.fail(
          new CreateError({
            ...reasonDetails("repo-missing"),
            message:
              "No repos are available. Run `outpost repo add <path>` first, or use `outpost create` with `--base-source` for registered local clones.",
          })
        );
      }

      repoIds = yield* Effect.tryPromise({
        try: (signal) => NewSelector.selectReposForNew({ availableRepos }, { signal }),
        catch: (error) =>
          new CreateError({
            ...reasonDetails("operation-failed"),
            message: error instanceof Error ? error.message : String(error),
          }),
      });
    }

    const data = yield* createResolvedWorkspace({
      ticket: parsedArgs.ticket,
      type: parsedArgs.type,
      repoIds,
      base: parsedArgs.base,
      baseSource: "cached-remote",
      dryRun: parsedArgs.dryRun,
      operation: "new",
    });

    return {
      command: "new",
      data,
    } satisfies CommandOutput<"new">;
  });
}

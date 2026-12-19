import path from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { ApplicationInvocation } from "./context.js";
import { acquireHomeLock } from "./mutation-lock.js";
import {
  AbsolutePathSchema,
  BranchNameSchema,
  isRepositoryId,
  RemoteUrlSchema,
  RepositoryIdSchema,
} from "./names.js";
import { asOutpostError, type OutpostError, outpostError } from "./outpost-error.js";
import { writeJsonFileAtomic } from "./store.js";

const CONFIG_VERSION = 4;
const REGISTRY_VERSION = 5;

const TAG_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

const ConfigSchema = Schema.Struct({
  version: Schema.Literal(CONFIG_VERSION),
  worktreesRoot: AbsolutePathSchema,
  /** Every root a recorded workspace may use; always includes worktreesRoot. */
  trustedWorktreesRoots: Schema.Array(AbsolutePathSchema),
  extraInstructions: Schema.String,
});
export type OutpostConfig = typeof ConfigSchema.Type;

const RepositorySchema = Schema.Struct({
  id: RepositoryIdSchema,
  remoteUrl: RemoteUrlSchema,
  baseBranch: Schema.optional(BranchNameSchema),
  tags: Schema.Array(Schema.String.check(Schema.isPattern(TAG_PATTERN))),
  addedAt: Schema.String,
});
export type Repository = typeof RepositorySchema.Type;

const RegistrySchema = Schema.Struct({
  version: Schema.Literal(REGISTRY_VERSION),
  repositories: Schema.Array(RepositorySchema),
});
type Registry = typeof RegistrySchema.Type;

export function validateTag(tag: string): Effect.Effect<void, OutpostError> {
  return TAG_PATTERN.test(tag)
    ? Effect.void
    : Effect.fail(
        outpostError(
          "invalid-arguments",
          `Invalid tag ${JSON.stringify(tag)}: use 1-64 lowercase letters, numbers, dots, underscores or hyphens, starting with a letter or number.`
        )
      );
}

export function validateRepositoryId(id: string): Effect.Effect<void, OutpostError> {
  return isRepositoryId(id)
    ? Effect.void
    : Effect.fail(
        outpostError(
          "invalid-arguments",
          `Invalid repository id ${JSON.stringify(id)}: use 1-64 lowercase letters, numbers, dots, underscores or hyphens that form a portable folder name.`
        )
      );
}

export function validateExtraInstructions(value: string): Effect.Effect<void, OutpostError> {
  return Buffer.byteLength(value, "utf8") <= 65536 && !value.includes("\0")
    ? Effect.void
    : Effect.fail(
        outpostError(
          "invalid-arguments",
          "Extra instructions must be UTF-8 text without NUL characters, at most 65536 bytes."
        )
      );
}

export function homePaths(home: string) {
  return {
    home,
    configFile: path.join(home, "config.json"),
    registryFile: path.join(home, "repos.json"),
  };
}

function defaultConfig(home: string): OutpostConfig {
  const worktreesRoot = path.join(home, "worktrees");
  return {
    version: CONFIG_VERSION,
    worktreesRoot,
    trustedWorktreesRoots: [worktreesRoot],
    extraInstructions: "",
  };
}

function unsupported(file: string, label: string, found: unknown, required: number) {
  const version = typeof found === "number" ? `version ${found}` : "an unversioned format";
  return outpostError(
    "unsupported-state",
    `${file} uses ${label} ${version}; this release needs version ${required} and will not migrate or rewrite it.`,
    "Keep the existing home for its workspaces and finish them with the release that created them or with Git. Point OUTPOST_HOME at a new directory, or move this home aside, then register repositories again with outpost repo add."
  );
}

function readVersioned<T>(
  file: string,
  label: "config" | "registry",
  version: number,
  schema: Schema.Decoder<T>
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(file))) return;
    const text = yield* fs.readFileString(file);
    const raw = yield* Effect.try({
      try: () => JSON.parse(text) as unknown,
      catch: () => outpostError("invalid-state", `${file} is not valid JSON.`),
    });
    const found =
      typeof raw === "object" && raw !== null && "version" in raw ? raw.version : undefined;
    if (found !== version) return yield* Effect.fail(unsupported(file, label, found, version));
    return yield* Schema.decodeUnknownEffect(schema)(raw, {
      onExcessProperty: "error",
    }).pipe(
      Effect.mapError((error) => outpostError("invalid-state", `Invalid ${file}: ${error.message}`))
    );
  }).pipe(Effect.mapError(asOutpostError("invalid-state")));
}

export type State = ReturnType<typeof homePaths> & {
  config: OutpostConfig;
  registry: Registry;
  /** Whether either state file exists. Missing files mean defaults, written on first change. */
  initialized: boolean;
};

export function loadState() {
  return Effect.gen(function* () {
    const { home } = yield* ApplicationInvocation;
    const paths = homePaths(home);
    const config = yield* readVersioned(paths.configFile, "config", CONFIG_VERSION, ConfigSchema);
    const registry = yield* readVersioned(
      paths.registryFile,
      "registry",
      REGISTRY_VERSION,
      RegistrySchema
    );
    const resolvedConfig = config ?? defaultConfig(home);
    yield* validateConfig(resolvedConfig);
    const resolvedRegistry: Registry = registry ?? { version: REGISTRY_VERSION, repositories: [] };
    yield* validateRegistry(resolvedRegistry);
    return {
      ...paths,
      config: resolvedConfig,
      registry: resolvedRegistry,
      initialized: config !== undefined || registry !== undefined,
    } satisfies State;
  });
}

export function loadForMutation(operation: string, dryRun = false) {
  return Effect.gen(function* () {
    // Refuse unsupported state before locking, then recheck for concurrent changes.
    const state = yield* loadState();
    if (dryRun) return state;
    yield* acquireHomeLock(state.home, operation);
    return yield* loadState();
  });
}

function validateConfig(config: OutpostConfig) {
  return Effect.gen(function* () {
    const roots = config.trustedWorktreesRoots;
    if (
      !roots.includes(config.worktreesRoot) ||
      new Set(roots).size !== roots.length ||
      roots.some((root) => !path.isAbsolute(root))
    )
      return yield* Effect.fail(
        outpostError(
          "invalid-state",
          "Config workspace roots must be absolute, unique and include worktreesRoot."
        )
      );
    yield* validateExtraInstructions(config.extraInstructions);
  });
}

function validateRegistry(registry: Registry) {
  return Effect.gen(function* () {
    const ids = new Set<string>();
    for (const repo of registry.repositories) {
      if (ids.has(repo.id))
        return yield* Effect.fail(
          outpostError("invalid-state", `Registry contains duplicate id ${repo.id}.`)
        );
      ids.add(repo.id);
      if (new Set(repo.tags).size !== repo.tags.length)
        return yield* Effect.fail(
          outpostError("invalid-state", `Registry contains duplicate tags on ${repo.id}.`)
        );
    }
  });
}

export function writeConfig(state: State, config: OutpostConfig) {
  return Effect.gen(function* () {
    yield* validateConfig(config);
    yield* writeJsonFileAtomic(state.configFile, config);
  }).pipe(Effect.mapError(asOutpostError()));
}

export function writeRegistry(state: State, registry: Registry) {
  return Effect.gen(function* () {
    yield* validateRegistry(registry);
    yield* writeJsonFileAtomic(state.registryFile, registry);
  }).pipe(Effect.mapError(asOutpostError()));
}

export function matchesTags(repo: { tags: readonly string[] }, tags: readonly string[]) {
  return tags.every((tag) => repo.tags.includes(tag));
}

export function findRepository(state: State, id: string) {
  const repo = state.registry.repositories.find((candidate) => candidate.id === id);
  return repo
    ? Effect.succeed(repo)
    : Effect.fail(outpostError("repo-missing", `Repository ${id} is not registered.`));
}

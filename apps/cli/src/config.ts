import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { invocation } from "./application/context.js";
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

export const OUTPOST_HOME_ENV = "OUTPOST_HOME";
export const CONFIG_VERSION = 4;
export const REGISTRY_VERSION = 5;

const TAG_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const absolutePath = AbsolutePathSchema;

/**
 * Agent skill preference, kept in a separate `preferences.json` (never in the
 * versioned config) so older CLIs sharing this home are unaffected by it.
 */
export const SkillPreferenceSchema = Schema.Struct({
  choice: Schema.Literals(["installed", "declined"]),
  /** CLI version the choice was made with. */
  version: Schema.String,
  at: Schema.String,
  /** Agent ids the user picked in the Skills CLI picker, when known. */
  agents: Schema.optional(Schema.Array(Schema.String)),
});
export type SkillPreference = typeof SkillPreferenceSchema.Type;

export const ConfigSchema = Schema.Struct({
  version: Schema.Literal(CONFIG_VERSION),
  /** Root for future workspaces. */
  worktreesRoot: absolutePath,
  /** Every root a recorded workspace may use; always includes worktreesRoot. */
  trustedWorktreesRoots: Schema.Array(absolutePath),
  extraInstructions: Schema.String,
});
export type OutpostConfig = typeof ConfigSchema.Type;

export const RepositorySchema = Schema.Struct({
  id: RepositoryIdSchema,
  /** Credential-free fetch URL. */
  remoteUrl: RemoteUrlSchema,
  /** Default base branch; absent means follow the remote HEAD. */
  baseBranch: Schema.optional(BranchNameSchema),
  tags: Schema.Array(Schema.String.check(Schema.isPattern(TAG_PATTERN))),
  addedAt: Schema.String,
});
export type Repository = typeof RepositorySchema.Type;

export const RegistrySchema = Schema.Struct({
  version: Schema.Literal(REGISTRY_VERSION),
  repositories: Schema.Array(RepositorySchema),
});
export type Registry = typeof RegistrySchema.Type;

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

export function resolveOutpostHome() {
  return Effect.gen(function* () {
    const path = yield* Path.Path;
    const selected = yield* invocation;
    if (Option.isSome(selected)) return selected.value.home;
    const configured = process.env[OUTPOST_HOME_ENV];
    if (configured) return path.resolve(configured);
    return path.resolve(process.env.HOME ?? process.env.USERPROFILE ?? process.cwd(), ".outpost");
  });
}

export type HomePaths = { home: string; configFile: string; registryFile: string };

export function homePaths(home: string) {
  return Effect.map(Path.Path, (path) => ({
    home,
    configFile: path.join(home, "config.json"),
    registryFile: path.join(home, "repos.json"),
  }));
}

export function defaultConfig(home: string) {
  return Effect.map(Path.Path, (path): OutpostConfig => {
    const worktreesRoot = path.join(home, "worktrees");
    return {
      version: CONFIG_VERSION,
      worktreesRoot,
      trustedWorktreesRoots: [worktreesRoot],
      extraInstructions: "",
    };
  });
}

/** Earlier releases' state stays byte-for-byte untouched; this release refuses to use it. */
function unsupported(file: string, label: string, found: unknown) {
  const version = typeof found === "number" ? `version ${found}` : "an unversioned format";
  return outpostError(
    "unsupported-state",
    `${file} uses ${label} ${version}; this release needs version ${label === "config" ? CONFIG_VERSION : REGISTRY_VERSION} and will not migrate or rewrite it.`,
    "Keep the existing home for its workspaces and finish them with the release that created them or with Git. Point OUTPOST_HOME at a new directory, or move this home aside, then register repositories again with outpost repo add."
  );
}

function readVersioned<S extends Schema.Top>(
  file: string,
  label: "config" | "registry",
  version: number,
  schema: S
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(file))) return Option.none<S["Type"]>();
    const text = yield* fs.readFileString(file);
    const raw = yield* Effect.try({
      try: () => JSON.parse(text) as unknown,
      catch: () => outpostError("invalid-state", `${file} is not valid JSON.`),
    });
    const found =
      typeof raw === "object" && raw !== null && "version" in raw ? raw.version : undefined;
    if (found !== version) return yield* Effect.fail(unsupported(file, label, found));
    const decoded = yield* Schema.decodeUnknownEffect(schema)(raw, {
      onExcessProperty: "error",
    }).pipe(
      Effect.mapError((error) => outpostError("invalid-state", `Invalid ${file}: ${error.message}`))
    );
    return Option.some(decoded as S["Type"]);
  }).pipe(Effect.mapError(asOutpostError("invalid-state")));
}

export type State = {
  home: string;
  paths: HomePaths;
  config: OutpostConfig;
  registry: Registry;
  /** Whether either state file exists. Missing files mean defaults, written on first change. */
  initialized: boolean;
};

export function loadState(home?: string) {
  return Effect.gen(function* () {
    const selectedHome = home ?? (yield* resolveOutpostHome());
    const paths = yield* homePaths(selectedHome);
    const config = yield* readVersioned(paths.configFile, "config", CONFIG_VERSION, ConfigSchema);
    const registry = yield* readVersioned(
      paths.registryFile,
      "registry",
      REGISTRY_VERSION,
      RegistrySchema
    );
    const resolvedConfig = Option.isSome(config)
      ? config.value
      : yield* defaultConfig(selectedHome);
    yield* validateConfig(resolvedConfig);
    const resolvedRegistry: Registry = Option.isSome(registry)
      ? registry.value
      : { version: REGISTRY_VERSION, repositories: [] };
    yield* validateRegistry(resolvedRegistry);
    return {
      home: selectedHome,
      paths,
      config: resolvedConfig,
      registry: resolvedRegistry,
      initialized: Option.isSome(config) || Option.isSome(registry),
    } satisfies State;
  });
}

function validateConfig(config: OutpostConfig) {
  return Effect.gen(function* () {
    const path = yield* Path.Path;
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
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(state.home, { recursive: true });
    yield* writeJsonFileAtomic(state.paths.configFile, config);
  }).pipe(Effect.mapError(asOutpostError("operation-failed")));
}

export function writeRegistry(state: State, registry: Registry) {
  return Effect.gen(function* () {
    yield* validateRegistry(registry);
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(state.home, { recursive: true });
    yield* writeJsonFileAtomic(state.paths.registryFile, registry);
  }).pipe(Effect.mapError(asOutpostError("operation-failed")));
}

export const PREFERENCES_FILE = "preferences.json";

function parseSkillPreference(raw: unknown): SkillPreference | null {
  if (typeof raw !== "object" || raw === null) return null;
  const skill = (raw as { skill?: unknown }).skill;
  if (typeof skill !== "object" || skill === null) return null;
  const { choice, version, at, agents } = skill as Record<string, unknown>;
  if (choice !== "installed" && choice !== "declined") return null;
  if (typeof version !== "string" || typeof at !== "string") return null;
  return {
    choice,
    version,
    at,
    ...(Array.isArray(agents)
      ? { agents: agents.filter((agent): agent is string => typeof agent === "string") }
      : {}),
  };
}

/**
 * The stored agent skill preference from `preferences.json`, or null when the
 * user has never been asked. Read tolerantly: a missing or malformed file is
 * simply "no preference", and never touches the versioned config/registry.
 */
export function readSkillPreference(home?: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const selected = home ?? (yield* resolveOutpostHome());
    const file = path.join(selected, PREFERENCES_FILE);
    if (!(yield* fs.exists(file))) return null;
    const text = yield* fs.readFileString(file).pipe(Effect.catch(() => Effect.succeed("")));
    let raw: unknown;
    try {
      raw = JSON.parse(text) as unknown;
    } catch {
      return null;
    }
    return parseSkillPreference(raw);
  }).pipe(Effect.catch(() => Effect.succeed(null)));
}

export function writeSkillPreference(
  choice: SkillPreference["choice"],
  version: string,
  agents: readonly string[] = [],
  home?: string
) {
  return Effect.gen(function* () {
    const path = yield* Path.Path;
    const selected = home ?? (yield* resolveOutpostHome());
    return yield* Effect.scoped(
      Effect.gen(function* () {
        yield* acquireHomeLock(selected, "skill preference");
        const preference: SkillPreference = {
          choice,
          version,
          at: new Date().toISOString(),
          agents: [...agents],
        };
        yield* writeJsonFileAtomic(path.join(selected, PREFERENCES_FILE), { skill: preference });
        return preference;
      })
    );
  }).pipe(Effect.mapError(asOutpostError("operation-failed")));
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

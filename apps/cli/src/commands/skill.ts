import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import nodePath from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { readSkillPreference, type SkillPreference, writeSkillPreference } from "../config.js";
import { runToolchain, runToolchainInherited } from "../npm-process.js";
import { asOutpostError, outpostError } from "../outpost-error.js";
import type { ResultData } from "../result-schemas.js";
import { GUIDANCE_PATHS } from "./guidance.js";

/** Pinned Vercel Skills CLI version; keep identical across the sibling CLIs. */
export const SKILLS_CLI_VERSION = "1.11.0";

export const SKILL_NAME = "outpost";

/** The Skills CLI's universal agent id (verified in skills@1.11.0's AGENT_SPECS). */
export const UNIVERSAL_AGENT_ID = "universal";

const AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/** Keep only plausible agent ids, deduped in first-seen order. */
export function sanitizeAgentIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (!AGENT_ID_PATTERN.test(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/** The host coding agent, from the environment the Skills CLI was launched in. */
export function hostAgentId(environment: NodeJS.ProcessEnv): string | undefined {
  const keys = Object.keys(environment);
  if (keys.some((key) => key === "CLAUDECODE" || key.startsWith("CLAUDE_CODE")))
    return "claude-code";
  if (keys.some((key) => key === "CODEX" || key.startsWith("CODEX_"))) return "codex";
  if (
    keys.some((key) => key.startsWith("OPENCODE")) ||
    environment.AI_AGENT?.trim().toLowerCase() === "opencode"
  )
    return "opencode";
  if (keys.some((key) => key.startsWith("COPILOT_"))) return "github-copilot";
  return undefined;
}

/**
 * Bounded non-interactive agent list — never bare `-y` (which would install
 * to every agent) and never `--agent *`. Replays an installed preference's
 * picks plus the universal target so the canonical copy exists; otherwise
 * falls back to universal plus the host agent.
 */
export function boundedSkillAgents(
  preference: SkillPreference | null,
  environment: NodeJS.ProcessEnv = process.env
): string[] {
  if (preference?.choice === "installed")
    return sanitizeAgentIds([...(preference.agents ?? []), UNIVERSAL_AGENT_ID]);
  const host = hostAgentId(environment);
  return sanitizeAgentIds([UNIVERSAL_AGENT_ID, ...(host ? [host] : [])]);
}

/**
 * The one base flag set for `skills add`. Interactive runs add no `--agent`
 * and no `-y`, so the Skills CLI shows its own agent picker; non-interactive
 * runs append a bounded `--agent` list plus `-y`. `--copy` keeps the
 * installed skill working after the package is replaced by an update and
 * avoids Windows symlink issues.
 */
export const SKILL_INSTALL_BASE_FLAGS = ["-g", "--skill", "*", "--copy", "--no-telemetry"] as const;

export function skillInstallArgs(
  skillDirectory: string = GUIDANCE_PATHS.skillDirectory,
  selection: { interactive: boolean; agents?: readonly string[] } = { interactive: false }
) {
  const tail: string[] = [];
  if (!selection.interactive) {
    const agents = sanitizeAgentIds(selection.agents ?? []);
    tail.push("--agent", ...(agents.length > 0 ? agents : [UNIVERSAL_AGENT_ID]), "-y");
  }
  return [
    "--yes",
    `skills@${SKILLS_CLI_VERSION}`,
    "add",
    skillDirectory,
    ...SKILL_INSTALL_BASE_FLAGS,
    ...tail,
  ] as const;
}

/** `npx skills remove` args for the user-wide install. */
export function skillRemoveArgs() {
  return [
    "--yes",
    `skills@${SKILLS_CLI_VERSION}`,
    "remove",
    SKILL_NAME,
    "-g",
    "-y",
    "--no-telemetry",
  ] as const;
}

export function userHomeDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  return environment.HOME ?? environment.USERPROFILE ?? homedir();
}

/** The canonical Agent Skills location (`~/.agents/skills/<name>`). */
export function installedSkillDirectory(
  environment: NodeJS.ProcessEnv = process.env,
  join: (...parts: string[]) => string = (...parts) => parts.join("/")
): string {
  return join(userHomeDirectory(environment), ".agents", "skills", SKILL_NAME);
}

export function installedSkillPath(
  environment: NodeJS.ProcessEnv = process.env,
  join: (...parts: string[]) => string = (...parts) => parts.join("/")
): string {
  return join(installedSkillDirectory(environment, join), "SKILL.md");
}

/**
 * The Skills CLI global lock path, resolved exactly as skills@1.11.0 does
 * in `getSkillLockPath`: `$XDG_STATE_HOME/skills/.skill-lock.json` when
 * XDG_STATE_HOME is set, else `~/.agents/.skill-lock.json`.
 */
export function skillLockPath(
  environment: NodeJS.ProcessEnv = process.env,
  join: (...parts: string[]) => string = (...parts) => parts.join("/")
): string {
  const xdg = environment.XDG_STATE_HOME;
  if (xdg) return join(xdg, "skills", ".skill-lock.json");
  return join(userHomeDirectory(environment), ".agents", ".skill-lock.json");
}

export function parseLastSelectedAgents(text: string): string[] {
  try {
    const raw = JSON.parse(text) as { lastSelectedAgents?: unknown };
    if (!Array.isArray(raw.lastSelectedAgents)) return [];
    return sanitizeAgentIds(
      raw.lastSelectedAgents.filter((agent): agent is string => typeof agent === "string")
    );
  } catch {
    return [];
  }
}

export type SkillLockSnapshot = {
  /** Raw `lastSelectedAgents` value, for change detection. */
  agentsJson: string;
  agents: string[];
  /** Serialized `skills[outpost]` lock entry, or null when absent. */
  entryJson: string | null;
};

/**
 * Stable stringify mirroring the Skills CLI's `stringifyLock`: object keys
 * sorted recursively, so a lock merely re-sorted on disk (which skills ≥1.10
 * does when the picker is submitted, before the confirm step) does not look
 * like a changed entry.
 */
export function stableStringifyLockEntry(entry: unknown): string {
  return JSON.stringify(
    entry,
    (_, value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
              a < b ? -1 : a > b ? 1 : 0
            )
          )
        : value,
    2
  );
}

/**
 * Snapshot of the Skills CLI lock fields install success depends on. The
 * Skills CLI exits 0 even when its picker/confirm is cancelled, so a landed
 * install is proved by outpost's lock entry being new or changed.
 */
export function parseSkillLockSnapshot(text: string): SkillLockSnapshot {
  try {
    const raw = JSON.parse(text) as { lastSelectedAgents?: unknown; skills?: unknown };
    const entry =
      typeof raw.skills === "object" && raw.skills !== null
        ? (raw.skills as Record<string, unknown>)[SKILL_NAME]
        : undefined;
    return {
      agentsJson: JSON.stringify(raw.lastSelectedAgents ?? null),
      agents: parseLastSelectedAgents(text),
      entryJson:
        typeof entry === "object" && entry !== null ? stableStringifyLockEntry(entry) : null,
    };
  } catch {
    return { agentsJson: "null", agents: [], entryJson: null };
  }
}

export function skillLockEntryChanged(
  before: SkillLockSnapshot,
  after: SkillLockSnapshot
): boolean {
  return after.entryJson !== null && after.entryJson !== before.entryJson;
}

type SkillStatus = ResultData["skill status"];

function statusData(
  preference: SkillPreference | null,
  physicallyInstalled: boolean,
  matchesBundled: boolean,
  cliVersion: string
): SkillStatus {
  return {
    installed: physicallyInstalled,
    installedVersion:
      physicallyInstalled && preference?.choice === "installed" ? preference.version : null,
    cliVersion,
    choice: preference?.choice ?? null,
    agents: preference?.agents ?? [],
    matchesBundled,
    preference,
  };
}

async function listFiles(root: string): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = nodePath.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) files.set(nodePath.relative(root, full), await readFile(full));
    }
  };
  await walk(root);
  return files;
}

/** Sorted relative file lists compared byte for byte; any failure is "no match". */
export async function directoriesMatch(left: string, right: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([listFiles(left), listFiles(right)]);
    const aNames = [...a.keys()].sort();
    const bNames = [...b.keys()].sort();
    if (aNames.length !== bNames.length || aNames.some((name, i) => name !== bNames[i]))
      return false;
    return aNames.every((name) =>
      Buffer.from(a.get(name) ?? []).equals(Buffer.from(b.get(name) ?? []))
    );
  } catch {
    return false;
  }
}

function installedDir(join: (...parts: string[]) => string): string {
  return join(userHomeDirectory(), ".agents", "skills", SKILL_NAME);
}

export function skillStatus(version: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const preference = yield* readSkillPreference();
    const canonical = installedDir(path.join);
    const physical = yield* fs.exists(path.join(canonical, "SKILL.md"));
    const matches = physical
      ? yield* Effect.promise(() => directoriesMatch(canonical, GUIDANCE_PATHS.skillDirectory))
      : false;
    return statusData(preference, physical, matches, version);
  });
}

function operationFailed(verb: "install" | "remove", detail: string) {
  const cleaned = detail.trim().replace(/\s+/g, " ");
  const snippet = cleaned.length > 0 ? ` ${cleaned.slice(0, 400)}` : "";
  return outpostError(
    "operation-failed",
    `Could not ${verb} the outpost agent skill.${snippet}`,
    `Check that npx is available and you are online, then retry outpost skill ${verb}.`
  );
}

/** Lock files larger than this are treated as unreadable (fail closed). */
export const SKILL_LOCK_MAX_BYTES = 1024 * 1024;

const EMPTY_LOCK_SNAPSHOT: SkillLockSnapshot = { agentsJson: "null", agents: [], entryJson: null };

/**
 * Bounded lock read: stat first, require a regular file, cap at
 * `SKILL_LOCK_MAX_BYTES`. Oversize, non-regular, missing or unreadable locks
 * yield an empty snapshot, so an oversize lock can never read as "landed".
 */
function readLockSnapshot(
  fs: FileSystem.FileSystem,
  lockFile: string
): Effect.Effect<SkillLockSnapshot> {
  return Effect.gen(function* () {
    const info = yield* fs.stat(lockFile).pipe(Effect.catch(() => Effect.succeed(null)));
    if (!info || info.type !== "File" || info.size > BigInt(SKILL_LOCK_MAX_BYTES))
      return EMPTY_LOCK_SNAPSHOT;
    const text = yield* fs.readFileString(lockFile).pipe(Effect.catch(() => Effect.succeed("")));
    if (Buffer.byteLength(text, "utf8") > SKILL_LOCK_MAX_BYTES) return EMPTY_LOCK_SNAPSHOT;
    return parseSkillLockSnapshot(text);
  });
}

export type SkillInstallOptions = {
  asJson?: boolean;
  home?: string;
  /** Defaults to both stdio streams being TTYs (and not --json). */
  interactive?: boolean;
};

export function installSkill(version: string, options: SkillInstallOptions = {}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const interactive =
      options.interactive ??
      (process.stdin.isTTY === true && process.stdout.isTTY === true && !options.asJson);
    const previous = yield* readSkillPreference(options.home);
    const agents = interactive ? undefined : boundedSkillAgents(previous, process.env);
    const args = skillInstallArgs(GUIDANCE_PATHS.skillDirectory, { interactive, agents });
    const lockFile = skillLockPath(process.env, path.join);
    const before = yield* readLockSnapshot(fs, lockFile);
    const result = yield* Effect.tryPromise({
      try: () =>
        interactive
          ? runToolchainInherited("npx", args, { timeoutMs: 300_000 })
          : runToolchain("npx", args, { timeoutMs: 300_000 }),
      catch: (error) => asOutpostError("operation-failed")(error as Error),
    });
    if (result.exitCode !== 0)
      return yield* Effect.fail(operationFailed("install", result.stderr || result.stdout));

    // The Skills CLI exits 0 on picker/confirm cancellation too. The install
    // only landed if outpost's lock entry is new or changed; otherwise store
    // nothing and fail.
    const after = yield* readLockSnapshot(fs, lockFile);
    if (!skillLockEntryChanged(before, after))
      return yield* Effect.fail(
        operationFailed(
          "install",
          "the Skills CLI finished without installing outpost (the picker or confirmation may have been cancelled)"
        )
      );

    // Store the picked agents only when the picker actually changed them.
    const pickedAgents = interactive
      ? after.agentsJson !== before.agentsJson
        ? after.agents
        : []
      : (agents ?? []);

    // Only claim success once the skill copy has actually landed; an agent
    // picked in the Skills CLI may live outside the canonical directory, so
    // `installed` below reflects the canonical copy specifically.
    const canonical = installedDir(path.join);
    const landed = yield* fs.exists(path.join(canonical, "SKILL.md"));
    const preference = yield* writeSkillPreference(
      "installed",
      version,
      pickedAgents,
      options.home
    ).pipe(
      Effect.catch((error) =>
        Effect.fail(
          operationFailed(
            "install",
            `the skill was downloaded but saving your choice failed: ${error instanceof Error ? error.message : String(error)}`
          )
        )
      )
    );
    const matches = landed
      ? yield* Effect.promise(() => directoriesMatch(canonical, GUIDANCE_PATHS.skillDirectory))
      : false;
    return statusData(preference, landed, matches, version);
  });
}

export function removeSkill(version: string, options: SkillInstallOptions = {}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const result = yield* Effect.tryPromise({
      try: () => runToolchain("npx", skillRemoveArgs(), { timeoutMs: 300_000 }),
      catch: (error) => asOutpostError("operation-failed")(error as Error),
    });
    if (result.exitCode !== 0)
      return yield* Effect.fail(operationFailed("remove", result.stderr || result.stdout));
    const preference = yield* writeSkillPreference("declined", version, [], options.home).pipe(
      Effect.catch((error) =>
        Effect.fail(
          operationFailed(
            "remove",
            `the skill was removed but saving your choice failed: ${error instanceof Error ? error.message : String(error)}`
          )
        )
      )
    );
    const canonical = installedDir(path.join);
    const stillThere = yield* fs.exists(path.join(canonical, "SKILL.md"));
    const matches = stillThere
      ? yield* Effect.promise(() => directoriesMatch(canonical, GUIDANCE_PATHS.skillDirectory))
      : false;
    return statusData(preference, stillThere, matches, version);
  });
}

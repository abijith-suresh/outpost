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

/**
 * The one base flag set for `skills add`. Interactive runs add no `--agent`
 * and no `-y`, so the Skills CLI shows its own agent picker; non-interactive
 * runs append any stored `--agent` picks (never `*`) plus `-y`. `--copy`
 * keeps the installed skill working after the package is replaced by an
 * update and avoids Windows symlink issues.
 */
export const SKILL_INSTALL_BASE_FLAGS = ["-g", "--skill", "*", "--copy", "--no-telemetry"] as const;

export function skillInstallArgs(
  skillDirectory: string = GUIDANCE_PATHS.skillDirectory,
  selection: { interactive: boolean; agents?: readonly string[] } = { interactive: false }
) {
  const tail: string[] = [];
  if (!selection.interactive) {
    if (selection.agents && selection.agents.length > 0) tail.push("--agent", ...selection.agents);
    tail.push("-y");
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
    return raw.lastSelectedAgents.filter((agent): agent is string => typeof agent === "string");
  } catch {
    return [];
  }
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
    installedVersion: preference?.choice === "installed" ? preference.version : null,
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
    const agents = interactive ? undefined : (previous?.agents ?? []);
    const args = skillInstallArgs(GUIDANCE_PATHS.skillDirectory, { interactive, agents });
    const result = yield* Effect.tryPromise({
      try: () =>
        interactive
          ? runToolchainInherited("npx", args, { timeoutMs: 300_000 })
          : runToolchain("npx", args, { timeoutMs: 300_000 }),
      catch: (error) => asOutpostError("operation-failed")(error as Error),
    });
    if (result.exitCode !== 0)
      return yield* Effect.fail(operationFailed("install", result.stderr || result.stdout));

    let pickedAgents = agents ?? [];
    if (interactive) {
      const lockFile = skillLockPath(process.env, path.join);
      const text = yield* fs.readFileString(lockFile).pipe(Effect.catch(() => Effect.succeed("")));
      pickedAgents = parseLastSelectedAgents(text);
    }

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

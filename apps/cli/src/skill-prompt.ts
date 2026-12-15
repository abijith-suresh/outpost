import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { findCommandPrefix } from "./command-spec.js";
import { installSkill } from "./commands/skill.js";
import { readSkillPreference, writeSkillPreference } from "./config.js";
import { commandTokens } from "./early-output.js";

export const SKILL_PROMPT_ENV = "OUTPOST_NO_SKILL_PROMPT";
export const SKILL_PROMPT_TIMEOUT_MS = 60_000;
export const SKILL_PROMPT = `Install the outpost agent skill so your coding agents know how to use outpost? You'll choose which agents next. [Y/n]`;

const EXCLUDED_COMMANDS = new Set(["skill", "update", "ui", "manage", "describe", "help"]);

/**
 * Environments that show the command is running inside a coding agent
 * harness (possibly behind a PTY), where a human cannot answer.
 */
export function isAgentEnvironment(environment: NodeJS.ProcessEnv): boolean {
  if (environment.CURSOR_EXTENSION_HOST_ROLE === "agent-exec") return true;
  for (const key of Object.keys(environment)) {
    if (
      key === "AI_AGENT" ||
      key === "CLAUDECODE" ||
      key === "CLAUDE_CODE" ||
      key.startsWith("CLAUDE_CODE_") ||
      key === "CODEX" ||
      key.startsWith("CODEX_") ||
      key.startsWith("OPENCODE") ||
      key === "GEMINI_CLI" ||
      key.startsWith("GEMINI_CLI_") ||
      key === "CURSOR_AGENT" ||
      key.startsWith("CURSOR_AGENT_") ||
      key === "CURSOR_TRACE_ID" ||
      key === "ANTIGRAVITY_AGENT" ||
      key === "AUGMENT_AGENT" ||
      key === "REPL_ID" ||
      key.startsWith("COPILOT_") ||
      key.startsWith("AIDER_") ||
      key === "AIDER"
    )
      return true;
  }
  return false;
}

export function skillPromptOptedOut(environment: NodeJS.ProcessEnv): boolean {
  const value = environment[SKILL_PROMPT_ENV]?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

export type PromptIo = { stdinTTY: boolean; stdoutTTY: boolean };

/**
 * Ask at most once an explicit answer is given: only for an interactive
 * human run with no stored choice. Agents (TTY or not), scripts, failed
 * commands, `stop`-type commands and unknown commands are never prompted.
 */
export function shouldPromptForSkill(
  argv: readonly string[],
  environment: NodeJS.ProcessEnv,
  io: PromptIo,
  hasStoredPreference: boolean,
  commandExitCode = 0
): boolean {
  if (hasStoredPreference) return false;
  if (commandExitCode !== 0) return false;
  if (!io.stdinTTY || !io.stdoutTTY) return false;
  if (environment.CI) return false;
  if (isAgentEnvironment(environment)) return false;
  if (skillPromptOptedOut(environment)) return false;
  if (argv.includes("--json") || argv.includes("--help") || argv.includes("--version"))
    return false;
  const tokens = commandTokens(argv);
  if (tokens.length === 0) return false;
  if (tokens[1] === "stop") return false;
  if (EXCLUDED_COMMANDS.has(tokens[0] as string)) return false;
  if (!findCommandPrefix(tokens)) return false;
  return true;
}

/** Only an explicit Enter, `y` or `yes` means yes; anything else typed is a no. */
export function parseSkillPromptAnswer(answer: string): boolean {
  const normalized = answer.trim().toLowerCase();
  return normalized === "" || normalized === "y" || normalized === "yes";
}

/**
 * Read one line, or null for no answer: EOF/Ctrl-D before a line, a read
 * error, or the timeout all mean no answer (store nothing, install nothing).
 */
export function readPromptLine(
  timeoutMs: number = SKILL_PROMPT_TIMEOUT_MS,
  input: Readable = process.stdin
): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const readline = createInterface({ input, terminal: false });
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      readline.close();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref?.();
    readline.once("line", (line) => finish(line));
    readline.once("close", () => finish(null));
  });
}

/**
 * After a successful command in the binary entry point, offer the agent
 * skill once. A failed install stores nothing, prints a one-line hint, and
 * never changes the exit code. No answer (EOF/timeout) stores nothing.
 */
export function maybePromptForSkill(
  argv: readonly string[],
  version: string,
  commandExitCode = 0,
  timeoutMs: number = SKILL_PROMPT_TIMEOUT_MS
): Effect.Effect<
  void,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  return Effect.gen(function* () {
    if (commandExitCode !== 0) return;
    const state = yield* Effect.option(readSkillPreference());
    if (Option.isNone(state)) return;
    const io = {
      stdinTTY: process.stdin.isTTY === true,
      stdoutTTY: process.stdout.isTTY === true,
    };
    if (!shouldPromptForSkill(argv, process.env, io, state.value !== null, commandExitCode)) return;
    yield* Effect.sync(() => process.stdout.write(`${SKILL_PROMPT} `));
    const answer = yield* Effect.tryPromise({
      try: () => readPromptLine(timeoutMs),
      catch: () => new Error("prompt read failed"),
    }).pipe(Effect.catch(() => Effect.succeed(null)));
    if (answer === null) return;
    if (!parseSkillPromptAnswer(answer)) {
      yield* writeSkillPreference("declined", version).pipe(Effect.ignore);
      return;
    }
    yield* installSkill(version).pipe(
      Effect.catch(() =>
        Console.error("Could not install the outpost agent skill. Run outpost skill install later.")
      )
    );
  }).pipe(Effect.ignore);
}

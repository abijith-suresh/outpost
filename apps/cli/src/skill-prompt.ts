import type { Readable } from "node:stream";
import { findCommandPrefix } from "./command-spec.js";
import { commandTokens } from "./early-output.js";

export const SKILL_PROMPT = `Install the outpost agent skill so your coding agents know how to use outpost? You'll choose which agents next. [Y/n]`;

/** Agents the Skills CLI can install for, keyed by its agent ids. */
const SKILLS_AGENTS: ReadonlyArray<
  readonly [id: string, matches: (key: string, environment: NodeJS.ProcessEnv) => boolean]
> = [
  ["claude-code", (key) => key === "CLAUDECODE" || key.startsWith("CLAUDE_CODE")],
  ["codex", (key) => key === "CODEX" || key.startsWith("CODEX_")],
  [
    "opencode",
    (key, environment) =>
      key.startsWith("OPENCODE") ||
      (key === "AI_AGENT" && environment.AI_AGENT?.trim().toLowerCase() === "opencode"),
  ],
  ["github-copilot", (key) => key.startsWith("COPILOT_")],
];

const OTHER_AGENT_KEYS =
  /^(AI_AGENT|GEMINI_CLI(_.*)?|CURSOR_AGENT(_.*)?|CURSOR_TRACE_ID|ANTIGRAVITY_AGENT|AUGMENT_AGENT|REPL_ID|AIDER(_.*)?)$/;

/** The coding agent running this process, as a Skills CLI agent id. */
export function hostAgentId(environment: NodeJS.ProcessEnv): string | undefined {
  const keys = Object.keys(environment);
  return SKILLS_AGENTS.find(([, matches]) => keys.some((key) => matches(key, environment)))?.[0];
}

/** A coding agent harness runs this process (possibly behind a PTY), so no human can answer. */
export function isAgentEnvironment(environment: NodeJS.ProcessEnv): boolean {
  return (
    environment.CURSOR_EXTENSION_HOST_ROLE === "agent-exec" ||
    hostAgentId(environment) !== undefined ||
    Object.keys(environment).some((key) => OTHER_AGENT_KEYS.test(key))
  );
}

const NEVER_OFFERED = new Set(["skill", "update", "ui", "describe", "help"]);

/**
 * Whether a successful command may offer the agent skill: only to a person at an interactive
 * terminal, never to agents, CI, scripts, JSON output or the skill, update and UI commands.
 * Pure and import-light, so the warm path can decide without loading the runtime.
 */
export function shouldOfferSkill(
  argv: readonly string[],
  environment: NodeJS.ProcessEnv = process.env,
  io = { stdinTTY: process.stdin.isTTY === true, stdoutTTY: process.stdout.isTTY === true }
): boolean {
  const optOut = environment.OUTPOST_NO_SKILL_PROMPT?.trim().toLowerCase();
  if (
    !io.stdinTTY ||
    !io.stdoutTTY ||
    environment.CI ||
    isAgentEnvironment(environment) ||
    optOut === "1" ||
    optOut === "true" ||
    optOut === "yes" ||
    argv.some((arg) => arg === "--json" || arg === "--help" || arg === "--version")
  )
    return false;
  const spec = findCommandPrefix(commandTokens(argv));
  return spec !== undefined && !NEVER_OFFERED.has(spec.path[0] as string);
}

/** Only an explicit Enter, `y` or `yes` means yes; anything else typed is a no. */
export function parseSkillPromptAnswer(answer: string): boolean {
  const normalized = answer.trim().toLowerCase();
  return normalized === "" || normalized === "y" || normalized === "yes";
}

/** One line, or null for no answer: EOF, a read error or the timeout. */
export async function readPromptLine(
  timeoutMs = 60_000,
  input: Readable = process.stdin
): Promise<string | null> {
  const { createInterface } = await import("node:readline");
  return new Promise((resolve) => {
    const readline = createInterface({ input, terminal: false });
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      readline.close();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref();
    readline.once("line", finish);
    readline.once("close", () => finish(null));
  });
}

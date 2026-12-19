import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { type PlatformError, systemError } from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Stream from "effect/Stream";
import { invocation } from "./application/context.js";

// Git hooks export repository paths that override -C. Never verify one store and mutate another.
const repositoryVariables = new Set([
  "GIT_DIR",
  "GIT_COMMON_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_GRAFT_FILE",
  "GIT_SHALLOW_FILE",
  "GIT_NAMESPACE",
  "GIT_REPLACE_REF_BASE",
]);

/** Git must inherit PATH/HOME while refusing interactive credential prompts. */
export function gitCommand(...args: ReadonlyArray<string>): ChildProcess.Command {
  const platformOptions = process.platform === "win32" ? ["-c", "core.longpaths=true"] : [];
  return ChildProcess.make("git", [...platformOptions, ...args], {
    env: {
      GCM_INTERACTIVE: "never",
      GIT_TERMINAL_PROMPT: "0",
      // Trace2 can read global targets/configParams before repository discovery and expose URLs.
      GIT_TRACE2: "0",
      GIT_TRACE2_EVENT: "0",
      GIT_TRACE2_PERF: "0",
    },
  });
}

type CommandOptions = {
  env?: Readonly<Record<string, string>>;
  /** Defaults to OUTPOST_GIT_TIMEOUT_MS, or 120 seconds. */
  timeoutMs?: number;
  /** Per stream, retained bytes. Both pipes are drained even beyond this limit. */
  maxOutputBytes?: number;
};

function capture(stream: Stream.Stream<Uint8Array, PlatformError>, limit: number) {
  return Effect.suspend(() => {
    const decoder = new TextDecoder();
    let remaining = limit;
    let text = "";
    let truncated = false;
    return Stream.runForEach(stream, (chunk) =>
      Effect.sync(() => {
        const retained = chunk.subarray(0, remaining);
        text += decoder.decode(retained, { stream: true });
        remaining -= retained.byteLength;
        truncated ||= retained.byteLength < chunk.byteLength;
      })
    ).pipe(Effect.map(() => ({ text: text + decoder.decode(), truncated })));
  });
}

function executionError(description: string): PlatformError {
  return systemError({ _tag: "Unknown", module: "ChildProcess", method: "execute", description });
}

/** Each pipeline member owns a POSIX process group. Escalate if SIGTERM is ignored. */
function prepare(
  command: ChildProcess.Command,
  environment: Readonly<Record<string, string | undefined>>
): ChildProcess.Command {
  if (command._tag === "PipedCommand")
    return ChildProcess.pipeTo(
      prepare(command.left, environment),
      prepare(command.right, environment),
      command.options
    );
  const env = { ...environment, ...command.options.env };
  delete env.OUTPOST_WARM_RUNTIME;
  if (command.command === "git")
    for (const key of Object.keys(env)) {
      if (repositoryVariables.has(key.toUpperCase())) delete env[key];
    }
  return ChildProcess.make(command.command, command.args, {
    ...command.options,
    extendEnv: false,
    env,
    detached: process.platform !== "win32",
    killSignal: "SIGTERM",
    forceKillAfter: 1_000,
  });
}

/** Drain both pipes concurrently, including after truncation. Scope exit terminates the group. */
export function commandResult(command: ChildProcess.Command, options: CommandOptions = {}) {
  return Effect.gen(function* () {
    const selected = yield* invocation;
    const environment = Option.isSome(selected) ? selected.value.environment : process.env;
    const timeoutMs = options.timeoutMs ?? Number(environment.OUTPOST_GIT_TIMEOUT_MS ?? 120_000);
    const maxOutputBytes = options.maxOutputBytes ?? 256 * 1024;
    if (
      !Number.isFinite(timeoutMs) ||
      timeoutMs <= 0 ||
      !Number.isSafeInteger(maxOutputBytes) ||
      maxOutputBytes < 1
    ) {
      return yield* Effect.fail(
        executionError("Command timeout and output limit must be positive finite values.")
      );
    }
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* prepare(
          command,
          options.env ? { ...environment, ...options.env } : environment
        );
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [
            capture(child.stdout, maxOutputBytes),
            capture(child.stderr, maxOutputBytes),
            child.exitCode,
          ],
          { concurrency: "unbounded" }
        );
        return { stdout, stderr, exitCode };
      })
    ).pipe(
      Effect.timeoutOrElse({
        duration: timeoutMs,
        orElse: () =>
          Effect.fail(
            executionError(
              `Command timed out after ${timeoutMs}ms. Set OUTPOST_GIT_TIMEOUT_MS to change the limit.`
            )
          ),
      })
    );
  });
}

/** Exit-status probes explicitly accept nonzero statuses, but still drain both pipes. */
export function commandExitCode(command: ChildProcess.Command) {
  return commandResult(command).pipe(Effect.map((result) => result.exitCode));
}

export function commandString(command: ChildProcess.Command, options?: CommandOptions) {
  return Effect.gen(function* () {
    const { exitCode, stdout, stderr } = yield* commandResult(command, options);
    if (exitCode !== 0)
      return yield* Effect.fail(
        executionError(
          `Command failed (exit status ${exitCode}): ${stderr.text}${stderr.truncated ? " [stderr truncated]" : ""}`
        )
      );
    if (stdout.truncated)
      return yield* Effect.fail(
        executionError("Command stdout exceeded the configured output limit.")
      );
    return stdout.text;
  });
}

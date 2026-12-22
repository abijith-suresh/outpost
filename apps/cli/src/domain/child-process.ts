import * as Effect from "effect/Effect";
import { type PlatformError, systemError } from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Stream from "effect/Stream";
import { ApplicationInvocation } from "./context.js";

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

// Traces print credentials and private headers.
const diagnostics = /^GIT_(?:TRACE|CURL_VERBOSE)/i;

export type GitOptions = {
  env?: Readonly<Record<string, string>>;
  maxOutputBytes?: number;
  /** Keep only matching NUL-terminated records, so a listing of every file stays small. */
  keep?: RegExp;
};

function capture(stream: Stream.Stream<Uint8Array, PlatformError>, limit: number, keep?: RegExp) {
  const input = new TextDecoder();
  const decoder = new TextDecoder();
  let remaining = limit;
  let partial = "";
  const matching = (chunk: Uint8Array) => {
    const records = (partial + input.decode(chunk, { stream: true })).split("\0");
    partial = records.pop() ?? "";
    return Buffer.from(
      records
        .filter((record) => keep?.test(record))
        .map((record) => `${record}\0`)
        .join("")
    );
  };
  let text = "";
  let truncated = false;
  return Stream.runForEach(stream, (bytes) =>
    Effect.sync(() => {
      const chunk = keep ? matching(bytes) : bytes;
      const retained = chunk.subarray(0, remaining);
      text += decoder.decode(retained, { stream: true });
      remaining -= retained.byteLength;
      truncated ||= retained.byteLength < chunk.byteLength;
    })
  ).pipe(Effect.map(() => ({ text: text + decoder.decode(), truncated })));
}

function executionError(description: string): PlatformError {
  return systemError({ _tag: "Unknown", module: "ChildProcess", method: "execute", description });
}

export function runGit(args: readonly string[], options: GitOptions = {}) {
  return Effect.gen(function* () {
    const { environment } = yield* ApplicationInvocation;
    const timeoutMs = Number(environment.OUTPOST_GIT_TIMEOUT_MS ?? 120_000);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
      return yield* Effect.fail(
        executionError("OUTPOST_GIT_TIMEOUT_MS must be positive and finite.")
      );

    const maxOutputBytes = options.maxOutputBytes ?? 256 * 1024;
    const platformOptions = process.platform === "win32" ? ["-c", "core.longpaths=true"] : [];
    const inherited = Object.entries(environment).filter(
      ([key]) => !repositoryVariables.has(key.toUpperCase()) && !diagnostics.test(key)
    );
    const env: NodeJS.ProcessEnv = {
      ...Object.fromEntries(inherited),
      ...options.env,
      GCM_INTERACTIVE: "never",
      GIT_TERMINAL_PROMPT: "0",
      // Configuration can also turn on trace2.
      GIT_TRACE2: "0",
      GIT_TRACE2_EVENT: "0",
      GIT_TRACE2_PERF: "0",
    };

    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* ChildProcess.make("git", [...platformOptions, ...args], {
          env,
          extendEnv: false,
          // Cancellation must also reach Git's subprocesses on POSIX.
          detached: process.platform !== "win32",
          killSignal: "SIGTERM",
          forceKillAfter: 1_000,
        });
        // Drain both pipes even after truncation so Git can exit.
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [
            capture(child.stdout, maxOutputBytes, options.keep),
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
              `Git timed out after ${timeoutMs}ms. Retry, or raise the limit with OUTPOST_GIT_TIMEOUT_MS.`
            )
          ),
      })
    );
  });
}

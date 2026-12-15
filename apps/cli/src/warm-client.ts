import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { type CliBuildInfo, getCliBuildInfo } from "./build-info.js";
import { findCommandPrefix, parseCommandInput, requireCommand } from "./command-spec.js";
import { commandTokens } from "./early-output.js";
import { reasonDetails } from "./error-reasons.js";
import {
  type CliControlOutcome,
  type CliStreamRequest,
  sendCliControl,
  sendControl,
} from "./manager/control.js";
import { readState, runtimeDirectory, type UiState, WARM_RUNTIME_ENV } from "./manager/runtime.js";
import { ensureManager } from "./manager/ui.js";

export function isDaemonDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.OUTPOST_NO_DAEMON?.trim().toLowerCase();
  return raw !== undefined && raw !== "" && raw !== "0" && raw !== "false";
}

function homeExists(home: string): boolean {
  try {
    return statSync(home).isDirectory();
  } catch {
    return false;
  }
}

function writeMidRequestError(
  commandName: string,
  asJson: boolean,
  onStderr: (chunk: string) => void
): void {
  const message =
    "The Outpost background process stopped before the command completed. Preserve state and inspect with outpost status or outpost doctor.";
  if (asJson) {
    onStderr(
      `${JSON.stringify(
        {
          ok: false,
          command: commandName,
          error: {
            ...reasonDetails("operation-failed"),
            code: "OPERATION_FAILED",
            message,
          },
          exitCode: 1,
        },
        null,
        2
      )}\n`
    );
  } else {
    onStderr(`${message}\n`);
  }
}

export type WarmRunOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  child?: string;
  buildInfo?: CliBuildInfo;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
};

/**
 * Serves eligible CLI commands via the shared per-home background process.
 * Returns `undefined` when the caller should fall back to the cold in-process runtime.
 */
export async function runWarm(
  argv: readonly string[],
  options: WarmRunOptions = {}
): Promise<number | undefined> {
  const env = options.env ?? process.env;
  if (isDaemonDisabled(env)) return undefined;

  const tokens = commandTokens(argv);
  const spec = findCommandPrefix(tokens);
  if (!spec) return undefined;
  const commandName = spec.path.join(" ");
  if (spec.execution === "cold") return undefined;

  try {
    parseCommandInput(requireCommand(spec.path), tokens.slice(spec.path.length));
  } catch {
    return undefined;
  }

  const cwd = options.cwd ?? process.cwd();
  // Resolve a relative OUTPOST_HOME against the caller's cwd, never the
  // daemon's: the absolute path is what gets forwarded below.
  const home = path.resolve(
    cwd,
    env.OUTPOST_HOME ?? path.join(env.HOME ?? env.USERPROFILE ?? cwd, ".outpost")
  );
  if (!homeExists(home)) return undefined;

  const buildInfo = options.buildInfo ?? getCliBuildInfo();
  const asJson = argv.includes("--json");
  const isMutation = spec.mutation && !argv.includes("--dry-run");
  const onStdout = options.onStdout ?? ((chunk: string) => process.stdout.write(chunk));
  const onStderr = options.onStderr ?? ((chunk: string) => process.stderr.write(chunk));

  let cancelledExitCode: number | undefined;
  let cancelTimer: ReturnType<typeof setTimeout> | undefined;
  let activeRequest:
    | { port: number; secret: string; requestId: string; abort: () => void }
    | undefined;

  const handleSignal = (signal: NodeJS.Signals) => {
    const code = signal === "SIGINT" ? 130 : 143;
    if (cancelledExitCode !== undefined) {
      activeRequest?.abort();
      process.exit(code);
    }
    cancelledExitCode = code;
    if (!activeRequest) {
      process.exit(code);
    }
    const { port, secret, requestId, abort } = activeRequest;
    void sendControl(port, { secret }, "cli-cancel", 1500, { requestId });
    cancelTimer = setTimeout(() => abort(), 5000);
    cancelTimer.unref();
  };

  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);

  const executeOn = async (state: UiState): Promise<CliControlOutcome> => {
    const requestId = randomUUID();
    const requestEnv: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(env)) {
      if (v !== undefined && k !== WARM_RUNTIME_ENV) requestEnv[k] = v;
    }
    // Forward the absolute home: the daemon would resolve a relative value
    // against its own cwd and refuse the request as a home mismatch.
    if (env.OUTPOST_HOME !== undefined) requestEnv.OUTPOST_HOME = home;
    const payload: CliStreamRequest = {
      version: buildInfo.version,
      buildId: buildInfo.buildId,
      requestId,
      argv: [...argv],
      cwd,
      env: requestEnv,
      tty: {
        stdoutIsTTY: Boolean(process.stdout.isTTY),
        stderrIsTTY: Boolean(process.stderr.isTTY),
        stdinIsTTY: Boolean(process.stdin.isTTY),
      },
    };
    return await sendCliControl(state.port, { secret: state.secret }, payload, {
      onStdout,
      onStderr,
      onHandle: (abort) => {
        activeRequest = { port: state.port, secret: state.secret, requestId, abort };
      },
    });
  };

  try {
    let state: UiState | undefined;
    const selected = await runtimeDirectory(home, false).catch(() => undefined);
    if (selected) {
      const current = await readState(selected.runtime);
      if (current === "invalid") return undefined;
      state = current;
    }

    let outcome: CliControlOutcome | undefined;
    let shouldRestartOrSpawn = state === undefined;

    if (state) {
      outcome = await executeOn(state);
      activeRequest = undefined;
      if (cancelledExitCode !== undefined) return cancelledExitCode;
      if (outcome.kind === "exit") return outcome.exitCode;
      if (outcome.kind === "mismatch") {
        if (outcome.active) return undefined;
        shouldRestartOrSpawn = true;
      } else if (outcome.kind === "busy") {
        const ping = await sendControl(state.port, { secret: state.secret }, "ping", 1500);
        if (
          ping.kind === "ok" &&
          (ping.data.version !== buildInfo.version || ping.data.buildId !== buildInfo.buildId)
        ) {
          if (ping.data.active === true) return undefined;
          shouldRestartOrSpawn = true;
        } else {
          return undefined;
        }
      } else if (
        outcome.kind === "stopping" ||
        outcome.kind === "gone" ||
        outcome.kind === "foreign"
      ) {
        shouldRestartOrSpawn = true;
      } else if (outcome.kind === "aborted") {
        if (!outcome.started || (!isMutation && !outcome.wroteOutput)) return undefined;
        writeMidRequestError(commandName, asJson, onStderr);
        return 1;
      } else {
        // unresponsive
        return undefined;
      }
    }

    if (shouldRestartOrSpawn) {
      if (cancelledExitCode !== undefined) return cancelledExitCode;
      const spawned = await ensureManager(home, 0, options.child, buildInfo).catch(() => undefined);
      if (!spawned) return undefined;
      if (cancelledExitCode !== undefined) return cancelledExitCode;
      outcome = await executeOn(spawned);
      activeRequest = undefined;
      if (cancelledExitCode !== undefined) return cancelledExitCode;
      if (outcome.kind === "exit") return outcome.exitCode;
      if (outcome.kind === "aborted" && outcome.started && (isMutation || outcome.wroteOutput)) {
        writeMidRequestError(commandName, asJson, onStderr);
        return 1;
      }
      return undefined;
    }

    return undefined;
  } catch {
    return undefined;
  } finally {
    if (cancelTimer) clearTimeout(cancelTimer);
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
  }
}

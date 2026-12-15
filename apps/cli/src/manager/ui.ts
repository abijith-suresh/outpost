import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { getCliBuildInfo } from "../build-info.js";
import { parseCommandInput, requireCommand } from "../command-spec.js";
import { commandTokens } from "../early-output.js";
import { type ControlReply, sendControl } from "./control.js";
import {
  acquireLaunchLock,
  EXIT,
  INSTANCE_ARGUMENT,
  PORT_ARGUMENT,
  readState,
  removeState,
  runtimeDirectory,
  selectedHome,
  statePath,
  takeExit,
  UiError,
  type UiState,
  WARM_RUNTIME_ENV,
} from "./runtime.js";

export { selectedHome };

const CHILD = fileURLToPath(new URL("./child.js", import.meta.url));
const READY_MS = 15_000;
const STOP_WAIT_MS = 30_000;

const control = (state: UiState, action: "ping" | "link" | "stop", timeoutMs?: number) =>
  sendControl(state.port, { secret: state.secret }, action, timeoutMs);
const invalidState = (runtime: string) =>
  new UiError(
    `Outpost UI state at ${statePath(runtime)} is unreadable or from another release. Stop the UI that wrote it, or remove that file if no UI is running.`
  );
const unresponsive = (state: UiState, runtime: string, reply: ControlReply) =>
  new UiError(
    reply.kind === "busy"
      ? `The Outpost UI on port ${state.port} is busy. Its state is kept; retry in a moment.`
      : `The Outpost UI on port ${state.port} is not responding. Its state is kept at ${statePath(runtime)}; retry, or end process ${state.pid} after confirming it is Outpost.`
  );
/** Only a refused connection or an unproven 200 shows the recorded instance is gone. */
const stale = (reply: ControlReply) => reply.kind === "gone" || reply.kind === "foreign";

/** Polls until our listener is gone. True when it stopped within the wait. */
async function waitGone(state: UiState, waitMs: number) {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    if (stale(await control(state, "ping", 2000))) return true;
    await delay(200);
  }
  return false;
}

/** One Windows command-line argument, quoted by the rules the C runtime parses. */
export function quoteWindowsArgument(value: string) {
  if (value && !/[\s"]/.test(value)) return value;
  let quoted = '"';
  let slashes = 0;
  for (const character of value) {
    if (character === "\\") slashes++;
    else if (character === '"') {
      quoted += `${"\\".repeat(slashes * 2 + 1)}"`;
      slashes = 0;
    } else {
      quoted += `${"\\".repeat(slashes)}${character}`;
      slashes = 0;
    }
  }
  return `${quoted}${"\\".repeat(slashes * 2)}"`;
}

/**
 * The script runs with values from its environment, never from its command line. Start-Process
 * without redirection or -NoNewWindow uses ShellExecuteEx, which creates the manager without
 * inheriting handles. A plain spawn would give the long-lived manager every inheritable handle
 * the CLI itself inherited from cmd.exe and its callers, including a caller's output pipe, which
 * then never closes.
 */
const WINDOWS_LAUNCH = [
  "$ErrorActionPreference = 'Stop'",
  "$file = $env:OUTPOST_UI_FILE",
  "$arguments = $env:OUTPOST_UI_ARGUMENTS",
  "Remove-Item Env:OUTPOST_UI_FILE, Env:OUTPOST_UI_ARGUMENTS",
  "Start-Process -FilePath $file -ArgumentList $arguments -WindowStyle Hidden",
].join("\n");

function launch(home: string, args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, OUTPOST_HOME: home };
  delete env[WARM_RUNTIME_ENV];
  if (process.platform !== "win32")
    return spawn(process.execPath, args, {
      cwd: home,
      detached: true,
      stdio: "ignore",
      env,
    });
  // The manager's working directory is this short-lived launcher's, so it is set here.
  return spawn(
    "powershell.exe",
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(WINDOWS_LAUNCH, "utf16le").toString("base64"),
    ],
    {
      cwd: home,
      stdio: "ignore",
      windowsHide: true,
      env: {
        ...env,
        OUTPOST_UI_FILE: process.execPath,
        OUTPOST_UI_ARGUMENTS: args.map(quoteWindowsArgument).join(" "),
      },
    }
  );
}

async function spawnManager(
  home: string,
  runtime: string,
  port: number,
  child: string
): Promise<UiState> {
  const instance = randomUUID();
  const direct = process.platform !== "win32";
  const launcher = launch(home, [
    child,
    `${INSTANCE_ARGUMENT}${instance}`,
    `${PORT_ARGUMENT}${port}`,
  ]);
  // On POSIX the launcher is the manager; on Windows it only starts it and exits.
  let launcherExit: number | undefined;
  const launcherDone = new Promise<void>((resolve) => {
    launcher.once("error", () => {
      launcherExit = EXIT.failed;
      resolve();
    });
    launcher.once("exit", (code) => {
      launcherExit = code ?? EXIT.failed;
      resolve();
    });
  });
  let ready = false;
  try {
    const deadline = Date.now() + READY_MS;
    while (Date.now() < deadline) {
      const state = await readState(runtime);
      // Stale state was removed under the lock, so any live state is ours or a racing winner's.
      if (typeof state === "object") {
        const reply = await control(state, "ping");
        if (reply.kind === "ok") {
          ready = state.instance === instance;
          return state;
        }
      }
      const recorded = await takeExit(runtime, instance);
      const failure =
        recorded !== undefined
          ? `child exit ${recorded}`
          : direct && launcherExit !== undefined
            ? `child exit ${launcherExit}`
            : !direct && launcherExit
              ? `launcher exit ${launcherExit}`
              : undefined;
      if ((recorded ?? (direct ? launcherExit : undefined)) === EXIT.portUnavailable)
        throw new UiError(`Port ${port} is unavailable on 127.0.0.1. Choose another --port.`);
      // An instance that lost the publish race exits; the winner was checked above.
      if (failure)
        throw new UiError(
          `The Outpost UI could not start (${failure}). Check the selected home and bundled assets; existing state is preserved.`
        );
      await delay(50);
    }
    throw new UiError(
      `The Outpost UI did not become ready within ${READY_MS / 1000} seconds. Existing state is preserved.`
    );
  } finally {
    if (direct) {
      if (!ready && launcherExit === undefined) launcher.kill();
    } else if (launcherExit === undefined) {
      // The Windows launcher exits right after starting the manager. Wait for it, bounded, so
      // this CLI never returns while it still holds the caller's inherited handles. The bound
      // is unreferenced: the running launcher keeps the process alive, and once it exits the
      // timer must not hold an otherwise finished CLI open.
      await Promise.race([launcherDone, delay(10_000, undefined, { ref: false })]);
      if (launcherExit === undefined) launcher.kill();
    }
    launcher.unref();
    await takeExit(runtime, instance);
  }
}

/** Reconnects to this home's manager, replacing only provably stale state, or starts one. */
export async function ensureManager(
  home: string,
  port: number,
  child = CHILD,
  buildInfo = getCliBuildInfo()
) {
  const selected = await runtimeDirectory(home, true);
  if (!selected) throw new UiError("The selected home is unavailable.");
  const { runtime } = selected;
  const release = await acquireLaunchLock(runtime);
  try {
    const current = await readState(runtime);
    if (current === "invalid") throw invalidState(runtime);
    if (current) {
      let reply: ControlReply = await control(current, "ping");
      if (reply.kind === "ok" && reply.data.stopping === true) {
        if (!(await waitGone(current, 10_000)))
          throw new UiError(
            "The Outpost UI is stopping after its active action finishes. Retry when it has stopped."
          );
        reply = { kind: "gone" };
      }
      if (reply.kind === "ok") {
        const sameBuild =
          reply.data.version === buildInfo.version && reply.data.buildId === buildInfo.buildId;
        if (!sameBuild) {
          if (reply.data.active === true)
            throw new UiError(
              `An Outpost process from another version on port ${current.port} is busy. Retry after its active action finishes.`
            );
          await control(current, "stop");
          if (!(await waitGone(current, 5000)))
            throw new UiError(
              `The Outpost process from another version on port ${current.port} did not stop in time.`
            );
          await removeState(runtime, current.instance);
          return await spawnManager(selected.home, runtime, port, child);
        }
        if (port !== 0 && port !== current.port)
          throw new UiError(
            `The Outpost UI is already running on port ${current.port}. Run outpost ui stop before choosing port ${port}.`
          );
        return current;
      }
      if (!stale(reply)) throw unresponsive(current, runtime, reply);
      // Nothing that holds this key answers on the port: the recorded instance is gone.
      await removeState(runtime, current.instance);
    }
    return await spawnManager(selected.home, runtime, port, child);
  } finally {
    await release().catch(() => {});
  }
}

/** A fresh one-time pairing link, built locally from the recorded port. */
export async function requestLink(state: UiState) {
  const reply = await control(state, "link");
  if (reply.kind !== "ok" || reply.data.stopping === true || typeof reply.data.link !== "string")
    throw new UiError("The Outpost UI stopped before it could issue a link. Run outpost ui again.");
  const proof = /^http:\/\/127\.0\.0\.1:(\d+)\/#pair=([0-9a-f]{64})$/.exec(reply.data.link);
  if (!proof || Number(proof[1]) !== state.port)
    throw new UiError("The Outpost UI returned an invalid link. Run outpost ui again.");
  return `http://127.0.0.1:${state.port}/#pair=${proof[2]}`;
}

export type StopOutcome = "not-running" | "stopped" | "finishing";
export async function stopManager(home: string): Promise<StopOutcome> {
  const selected = await runtimeDirectory(home, false);
  if (!selected) return "not-running";
  const { runtime } = selected;
  const current = await readState(runtime);
  if (current === "invalid") throw invalidState(runtime);
  if (!current) return "not-running";
  const reply = await control(current, "stop");
  if (reply.kind !== "ok" && !stale(reply)) throw unresponsive(current, runtime, reply);
  if (reply.kind !== "ok") {
    await removeState(runtime, current.instance);
    return "not-running";
  }
  if (!(await waitGone(current, STOP_WAIT_MS))) return "finishing";
  await removeState(runtime, current.instance);
  return "stopped";
}

/** Opens the URL without printing it. Resolves false when no opener could be started. */
function openBrowser(url: string) {
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  return new Promise<boolean>((resolve) => {
    const env = { ...process.env };
    delete env[WARM_RUNTIME_ENV];
    const opener = spawn(command as string, args as string[], {
      stdio: "ignore",
      windowsHide: true,
      env,
      // Keep a browser started directly by xdg-open out of this terminal's session.
      detached: process.platform !== "win32",
    });
    const timer = setTimeout(() => resolve(true), 1500);
    opener.once("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    opener.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
    opener.unref();
  });
}

export async function runUi(argv: readonly string[]): Promise<number> {
  const positional = commandTokens(argv);
  const stopping = positional[1] === "stop";
  try {
    if (argv.includes("--json")) throw new UiError("outpost ui does not support JSON output.");
    const tokens = [...argv];
    for (const word of stopping ? ["ui", "stop"] : ["ui"]) tokens.splice(tokens.indexOf(word), 1);
    let parsed: ReturnType<typeof parseCommandInput>;
    try {
      parsed = parseCommandInput(requireCommand(stopping ? ["ui", "stop"] : ["ui"]), tokens);
    } catch {
      throw new UiError(
        `Usage: outpost ${stopping ? "ui stop" : "ui [--open] [--port <port>]"}. Run outpost help ui.`
      );
    }
    const home = selectedHome();
    if (stopping) {
      const outcome = await stopManager(home);
      console.log(
        outcome === "stopped"
          ? "Stopped the Outpost UI."
          : outcome === "finishing"
            ? "The Outpost UI admits no new actions and stops when its active action finishes."
            : "The Outpost UI is not running."
      );
      return 0;
    }
    const values = parsed.options["--port"];
    const raw = Array.isArray(values) ? (values[0] ?? "") : "0";
    const port = Number(raw);
    if (!/^\d{1,5}$/.test(raw) || port > 65535)
      throw new UiError("--port must be a whole number from 0 to 65535.");
    const state = await ensureManager(home, port);
    const link = await requestLink(state);
    if (parsed.options["--open"]) {
      if (!(await openBrowser(link))) {
        console.error(
          "Could not open a browser. The Outpost UI is running; run outpost ui to print a private link instead."
        );
        return 1;
      }
      console.log("Opened the Outpost UI in your browser. Run outpost ui stop to stop it.");
      return 0;
    }
    console.log(
      `Outpost UI: ${link}\nThis private link works once, within 5 minutes. Run outpost ui for a new link and outpost ui stop to stop the UI.`
    );
    return 0;
  } catch (error) {
    console.error(
      error instanceof UiError
        ? error.message
        : `The Outpost UI could not ${stopping ? "stop" : "start"}. Check the selected home and local port; existing state is preserved.`
    );
    return 1;
  }
}

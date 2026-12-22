import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { failure } from "../protocol.js";
import { connect } from "../shared/connection.js";
import {
  buildId,
  home,
  host,
  log,
  privateDirectory,
  readDaemon,
  readPrivate,
} from "../shared/runtime.js";

function quoteWindowsArgument(value: string) {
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

// Start-Process without redirection uses ShellExecuteEx. Inheriting a caller's
// output pipe would keep that pipe open for the lifetime of the daemon.
const WINDOWS_LAUNCH = [
  "$ErrorActionPreference = 'Stop'",
  "$file = $env:OUTPOST_DAEMON_FILE",
  "$arguments = $env:OUTPOST_DAEMON_ARGUMENTS",
  "Remove-Item Env:OUTPOST_DAEMON_FILE, Env:OUTPOST_DAEMON_ARGUMENTS",
  "Start-Process -FilePath $file -ArgumentList $arguments -WindowStyle Hidden",
].join("\n");

function launch() {
  const args = [process.argv[1], "daemon", "run"];
  const env: NodeJS.ProcessEnv = { ...process.env, OUTPOST_HOME: home };
  if (process.platform !== "win32")
    return spawn(process.execPath, args, {
      cwd: home,
      detached: true,
      stdio: "ignore",
      env,
    });
  // The daemon's working directory is this short-lived launcher's, so it is set here.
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
        OUTPOST_DAEMON_FILE: process.execPath,
        OUTPOST_DAEMON_ARGUMENTS: args.map(quoteWindowsArgument).join(" "),
      },
    }
  );
}

const blocked =
  /\b(?:EACCES|EPERM|ERR_ACCESS_DENIED|EADDRNOTAVAIL|ENETUNREACH|ENETDOWN|EHOSTUNREACH)\b/;
const loopbackAction = `Ask for permission to listen and connect on loopback (${host}), then retry.`;

export function daemonFailure(error: NodeJS.ErrnoException) {
  if (error.syscall === "connect" && error.code && blocked.test(error.code))
    return failure(
      "daemon-unavailable",
      `Could not connect to ${host} (${error.code}).`,
      loopbackAction
    );
  const denied = error.message.includes(`listen on ${host}`) && blocked.test(error.message);
  return failure("daemon-unavailable", error.message, denied ? loopbackAction : undefined);
}

type Connection = NonNullable<Awaited<ReturnType<typeof connect>>>;

async function requestStop(connection: Connection) {
  // Other clients can close the old listener between hello and stop. Observe the
  // record to confirm shutdown even when the stop reply never reaches us.
  if (!connection.stopping) await connection.post("daemon/stop", {}).catch(() => {});
}

/** `wasRunning` tells a stop that ended Outpost apart from one that found nothing running. */
export async function control(stop: boolean) {
  privateDirectory(false);
  const state = readDaemon();
  const connection = state && (await connect(state));
  if (!connection) return { status: "stopped", wasRunning: false };
  try {
    if (!stop)
      return {
        status: connection.stopping ? "stopping" : "running",
        port: state.port,
        build: connection.build,
        wasRunning: true,
      };
    await requestStop(connection);
  } finally {
    connection.close();
  }
  const deadline = Date.now() + 30_000;
  while (readDaemon()?.instance === state.instance) {
    if (Date.now() > deadline) return { status: "stopping", wasRunning: true };
    await delay(25);
  }
  return { status: "stopped", wasRunning: true };
}

export async function call<T>(path: string, body: unknown): Promise<T> {
  privateDirectory(true);
  const build = buildId();
  const deadline = Date.now() + 30_000;
  let launched = false;
  let failed = false;
  let previousLog: string | undefined;
  let detail = "Outpost didn't start in time.";
  do {
    const state = readDaemon();
    let connection: Connection | undefined;
    try {
      connection = state && (await connect(state));
    } catch (error) {
      if (blocked.test((error as NodeJS.ErrnoException).code ?? "")) throw error;
      detail = `Couldn't confirm the running Outpost: ${(error as Error).message}.`;
      await delay(100);
      continue;
    }
    if (connection) {
      try {
        if (connection.build !== build) await requestStop(connection);
        else if (!connection.stopping) {
          const reply = await connection.post<T>(path, body).catch(() => {
            throw failure("interrupted", "Outpost stopped before answering.");
          });
          if (reply !== undefined) {
            if (!reply.ok) throw reply.error;
            return reply.data;
          }
        }
      } finally {
        connection.close();
      }
      detail = "The previous Outpost is still stopping.";
      launched = false;
      await delay(50);
    } else {
      if (!launched) {
        previousLog = readPrivate(log);
        const child = launch();
        child.once("error", () => {
          failed = true;
        });
        child.once("exit", (code) => {
          failed = code !== 0;
        });
        child.unref();
        launched = true;
      }
      // A line without its newline is still being written.
      const added = readPrivate(log)?.slice(previousLog?.length ?? 0) ?? "";
      if (failed || added.includes("\n"))
        throw new Error(added.trim().split("\n", 1)[0] || "Outpost failed to start.");
      await delay(10);
    }
  } while (Date.now() < deadline);
  throw failure(
    "daemon-unavailable",
    detail,
    "Retry. If it keeps failing, run outpost daemon run to see why."
  );
}

function openBrowser(url: string) {
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  return new Promise<boolean>((resolve) => {
    const opener = spawn(command as string, args as string[], {
      stdio: "ignore",
      windowsHide: true,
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

/** Opens the manager, or prints its private link when asked or when no browser opens in a terminal. */
export async function ui(
  print: boolean,
  deps: {
    link?: () => Promise<string>;
    open?: (url: string) => Promise<boolean>;
    isTTY?: boolean;
  } = {}
) {
  const url = await (deps.link ?? (() => call<string>("daemon/link", {})))();
  if (print) return `${url}\nOpen this private link within 5 minutes. It works once.`;
  if (await (deps.open ?? openBrowser)(url)) return "Opened the manager in your browser.";
  if (deps.isTTY ?? Boolean(process.stdout.isTTY))
    return `Couldn't open a browser. Open this private link within 5 minutes; it works once:\n${url}`;
  throw failure(
    "operation-failed",
    "Couldn't open a browser.",
    "Run outpost ui in your own terminal."
  );
}

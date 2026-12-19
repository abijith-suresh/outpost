import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { connect } from "../connection.js";
import { failure } from "../protocol.js";
import { buildId, home, log, privateDirectory, readDaemon, readPrivate } from "../runtime.js";

/** One Windows command-line argument, quoted by the rules the C runtime parses. */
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

/**
 * The script runs with values from its environment, never from its command line. Start-Process
 * without redirection or -NoNewWindow uses ShellExecuteEx, which creates the daemon without
 * inheriting handles. A plain spawn would give the long-lived daemon every inheritable handle
 * the CLI itself inherited from cmd.exe and its callers, including a caller's output pipe, which
 * then never closes.
 */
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

type Connection = NonNullable<Awaited<ReturnType<typeof connect>>>;

async function post<T>(connection: Connection, path: string, body: unknown) {
  const reply = await connection.post<T>(path, body).catch(() => {
    throw failure("interrupted", "The daemon connection closed before the result arrived.");
  });
  if (!reply.ok) throw reply.error;
  return reply.data;
}

async function current() {
  const state = readDaemon();
  if (!state) return;
  const connection = await connect(state);
  if (connection) return { state, connection };
}

export async function control(stop: boolean) {
  privateDirectory(false);
  const running = await current();
  if (!running) return { status: "stopped" };
  const { state, connection } = running;
  try {
    if (!stop)
      return {
        status: connection.stopping ? "stopping" : "running",
        port: state.port,
        build: connection.build,
      };
    if (!connection.stopping) await post(connection, "daemon/stop", {});
  } finally {
    connection.close();
  }
  const deadline = Date.now() + 30_000;
  while (readDaemon()?.instance === state.instance) {
    if (Date.now() > deadline) return { status: "stopping" };
    await delay(25);
  }
  return { status: "stopped" };
}

export async function call<T>(path: string, body: unknown): Promise<T> {
  privateDirectory(true);
  const build = buildId();
  const deadline = Date.now() + 30_000;
  let launched = false;
  let failed = false;
  let previousLog: string | undefined;
  do {
    const running = await current();
    if (running) {
      const { connection } = running;
      try {
        if (!connection.stopping) {
          if (connection.build === build) return await post<T>(connection, path, body);
          await post(connection, "daemon/stop", {});
        }
      } finally {
        connection.close();
      }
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
      if (failed || readPrivate(log) !== previousLog) break;
      await delay(10);
    }
  } while (Date.now() < deadline);
  const detail = readPrivate(log)
    ?.slice(previousLog?.length ?? 0)
    .trim()
    .split("\n")
    .at(-1);
  throw failure(
    "daemon-unavailable",
    detail || "Could not start a matching Outpost daemon in time."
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

export async function ui(open: boolean) {
  const url = await call<string>("daemon/link", {});
  if (open) {
    if (!(await openBrowser(url)))
      throw failure(
        "operation-failed",
        "Could not open a browser.",
        "Run outpost ui to print a private link."
      );
    return "Opened Outpost in your browser.";
  }
  return `${url}\nThis private link works once within 5 minutes. Run outpost daemon stop to stop the server.`;
}

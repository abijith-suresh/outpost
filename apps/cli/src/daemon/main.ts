import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, linkSync, lstatSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { connect } from "../shared/connection.js";
import {
  buildId,
  type Daemon,
  host,
  log,
  privateDirectory,
  readDaemon,
  record,
  secret,
} from "../shared/runtime.js";
import { createServer } from "./server.js";

function report(message: string, error?: unknown) {
  try {
    const info = lstatSync(log, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.nlink !== 1)) return;
    // Error messages can contain arguments or secrets. Keep just the stack frames.
    const lines = [`${new Date().toISOString()} ${message}`];
    if (error instanceof Error) lines.push(...(error.stack?.match(/^ +at .+$/gm) ?? []));
    appendFileSync(log, `${lines.join("\n")}\n`, { mode: 0o600 });
  } catch {
    // Diagnostics must not turn an operation failure into a daemon crash.
  }
}

async function publish(state: Daemon) {
  const previous = readDaemon();
  if (previous) {
    const live = await connect(previous);
    if (live) {
      live.close();
      return false;
    }
    if (readDaemon()?.instance === previous.instance) rmSync(record, { force: true });
  }
  // A hard link exposes only complete records, and only to one winner.
  const staged = `${record}.${state.instance}`;
  writeFileSync(staged, JSON.stringify(state), { mode: 0o600, flag: "wx" });
  try {
    linkSync(staged, record);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    unlinkSync(staged);
  }
}

export async function run(port: number) {
  privateDirectory(true);
  const state = {
    instance: randomUUID(),
    port,
    pid: process.pid,
    token: secret(),
    build: buildId(),
  };
  let stage = "load bundled UI";
  const listen = `listen on ${host}`;
  process.on("uncaughtExceptionMonitor", (error) => {
    // Node's permission model can throw during bind instead of emitting a server error.
    const denied =
      stage === listen && (error as NodeJS.ErrnoException).code === "ERR_ACCESS_DENIED";
    report(denied ? `Could not ${listen} (ERR_ACCESS_DENIED).` : "Uncaught exception.", error);
  });
  try {
    const { server, stop } = createServer(state, report);
    stage = listen;
    server.listen(port, host);
    await once(server, "listening");
    state.port = (server.address() as AddressInfo).port;
    stage = "publish daemon.json";
    const closed = once(server, "close");
    try {
      if (!(await publish(state))) return;
      stage = "shut down the daemon";
      const ownsRecord = () => readDaemon()?.instance === state.instance;
      const monitor = setInterval(() => {
        try {
          if (!ownsRecord()) stop();
        } catch {
          stop();
        }
      }, 1000);
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stop);
      await closed;
      clearInterval(monitor);
      if (ownsRecord()) unlinkSync(record);
    } finally {
      if (server.listening) server.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const message = `Could not ${stage}${code ? ` (${code})` : ""}.`;
    report(message);
    throw new Error(message);
  }
}

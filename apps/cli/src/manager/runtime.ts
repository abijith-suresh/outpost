import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/**
 * Runtime files for the on-demand manager, kept under `<home>/.ui`. They describe a running
 * process, not recorded Outpost state, and are removed when it stops.
 */
/** Stop after this long without a user or CLI action. Reads and polling never extend it. */
export const IDLE_MS = 30 * 60_000;
export const INSTANCE_ARGUMENT = "--outpost-ui-instance=";
export const PORT_ARGUMENT = "--outpost-ui-port=";
/** Set by warm manager/runtime children; cold-only commands refuse under it. */
export const WARM_RUNTIME_ENV = "OUTPOST_WARM_RUNTIME";
/** Child exit codes. Each names a startup stage, so failures are diagnosable without output. */
export const EXIT = {
  failed: 1,
  portUnavailable: 2,
  alreadyPublished: 3,
  runtime: 4,
  assets: 5,
  listen: 6,
  publish: 7,
} as const;

export type UiState = {
  format: 1;
  instance: string;
  pid: number;
  port: number;
  /** Control key. Private to the user; never sent over the wire or printed. */
  secret: string;
  startedAt: string;
};
export class UiError extends Error {}

const STATE = "state.json";
const LOCK = "launch.lock";
/** A launch finishes or fails well inside this. Older locks belong to interrupted starts. */
export const LAUNCH_LOCK_STALE_MS = 30_000;
const posix = process.platform !== "win32";
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const unsafe = (where: string) =>
  new UiError(`Outpost UI runtime files at ${where} are not a private directory owned by you.`);

export const statePath = (runtime: string) => path.join(runtime, STATE);

export function selectedHome(environment: NodeJS.ProcessEnv = process.env) {
  return path.resolve(
    environment.OUTPOST_HOME ??
      path.join(environment.HOME ?? environment.USERPROFILE ?? process.cwd(), ".outpost")
  );
}

/** Resolves `<home>/.ui`, creating it (and the home) only when asked. */
export async function runtimeDirectory(home: string, create: boolean) {
  if (create) await mkdir(home, { recursive: true });
  let real: string;
  try {
    real = await realpath(home);
  } catch (error) {
    if (!create && missing(error)) return undefined;
    throw error;
  }
  const runtime = path.join(real, ".ui");
  if (create)
    await mkdir(runtime, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(runtime);
  } catch (error) {
    if (!create && missing(error)) return undefined;
    throw error;
  }
  if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid()))
    throw unsafe(runtime);
  if (posix && (info.mode & 0o077) !== 0) await chmod(runtime, 0o700);
  return { home: real, runtime };
}

function decode(value: unknown): UiState | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const state = value as Record<string, unknown>;
  const keys = Object.keys(state).sort().join();
  if (
    keys !== "format,instance,pid,port,secret,startedAt" ||
    state.format !== 1 ||
    typeof state.instance !== "string" ||
    !/^[0-9a-f-]{36}$/.test(state.instance) ||
    !Number.isSafeInteger(state.pid) ||
    (state.pid as number) <= 0 ||
    !Number.isSafeInteger(state.port) ||
    (state.port as number) <= 0 ||
    (state.port as number) > 65535 ||
    typeof state.secret !== "string" ||
    !/^[0-9a-f]{64}$/.test(state.secret) ||
    typeof state.startedAt !== "string"
  )
    return undefined;
  return state as UiState;
}

/** Missing state is undefined. Unreadable or unsupported state is "invalid" and left in place. */
export async function readState(runtime: string): Promise<UiState | "invalid" | undefined> {
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    file = await open(
      statePath(runtime),
      posix ? constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK : constants.O_RDONLY
    );
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.size > 4096 ||
      (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
    )
      return "invalid";
    return decode(JSON.parse(await file.readFile("utf8"))) ?? "invalid";
  } catch (error) {
    if (missing(error)) return undefined;
    return "invalid";
  } finally {
    await file?.close();
  }
}

/** Publishes state exclusively: false when another instance already published. */
export async function publishState(runtime: string, state: UiState) {
  const temporary = path.join(runtime, `.state-${state.instance}.tmp`);
  try {
    const file = await open(temporary, "wx", 0o600);
    // No fsync: this describes a live process, and the Node permission model refuses fsync.
    try {
      await file.writeFile(JSON.stringify(state));
    } finally {
      await file.close();
    }
    // A hard link publishes the complete file atomically and fails if one already exists.
    await link(temporary, statePath(runtime)).catch(async (error: NodeJS.ErrnoException) => {
      if (!["EPERM", "ENOTSUP", "ENOSYS", "EXDEV"].includes(error.code ?? "")) throw error;
      // File systems without hard links: still exclusive; readers retry a partial file.
      await writeFile(statePath(runtime), JSON.stringify(state), { flag: "wx", mode: 0o600 });
    });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

const exitPath = (runtime: string, instance: string) => path.join(runtime, `exit-${instance}`);

/**
 * A failed start records only its numeric exit code, because on Windows the launcher holds no
 * handle to the manager it started.
 */
export async function recordExit(runtime: string, instance: string, code: number) {
  await writeFile(exitPath(runtime, instance), String(code), { flag: "wx", mode: 0o600 }).catch(
    () => {}
  );
}

/** Reads and removes a recorded start failure for this instance. */
export async function takeExit(runtime: string, instance: string) {
  const file = exitPath(runtime, instance);
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  await rm(file, { force: true }).catch(() => {});
  return /^\d{1,3}$/.test(text) ? Number(text) : 1;
}

/** Removes state only while it still names this instance. */
export async function removeState(runtime: string, instance: string) {
  const current = await readState(runtime);
  if (typeof current === "object" && current.instance === instance)
    await rm(statePath(runtime), { force: true });
}

function processGone(pid: unknown) {
  if (!Number.isSafeInteger(pid) || (pid as number) <= 0) return false;
  try {
    process.kill(pid as number, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * Serializes launches for one home. An interrupted start leaves a lock behind; it is
 * recoverable once its owner has exited or it is older than any launch can take. A PID that
 * looks alive (possibly reused) only makes us wait for the age limit, never act on it.
 */
export async function acquireLaunchLock(runtime: string, waitMs = 20_000) {
  const lock = path.join(runtime, LOCK);
  const contents = JSON.stringify({
    pid: process.pid,
    token: randomUUID(),
    startedAt: new Date().toISOString(),
  });
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const file = await open(lock, "wx", 0o600);
      try {
        await file.writeFile(contents);
      } finally {
        await file.close();
      }
      return async () => {
        if ((await readFile(lock, "utf8").catch(() => "")) === contents)
          await rm(lock, { force: true });
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const seen = await readFile(lock, "utf8").catch(() => undefined);
    const info = await stat(lock).catch(() => undefined);
    if (seen !== undefined && info) {
      let owner: unknown;
      try {
        owner = (JSON.parse(seen) as { pid?: unknown }).pid;
      } catch {}
      if (Date.now() - info.mtimeMs > LAUNCH_LOCK_STALE_MS || processGone(owner)) {
        // Remove it only if it is still the same abandoned lock.
        if ((await readFile(lock, "utf8").catch(() => undefined)) === seen)
          await rm(lock, { force: true });
        continue;
      }
    }
    if (Date.now() > deadline)
      throw new UiError("Another outpost ui launch is still starting. Retry in a moment.");
    await delay(100);
  }
}

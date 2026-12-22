import { createHmac, randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { failure } from "../protocol.js";

declare const OUTPOST_VERSION: string;
export const version = OUTPOST_VERSION;
export const host = "127.0.0.1";

// Records keep absolute paths, so every spelling of one home must resolve to the same path.
function canonical(path: string) {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

const { OUTPOST_HOME, HOME, USERPROFILE } = process.env;
export const home = canonical(
  resolve(OUTPOST_HOME || join(HOME ?? USERPROFILE ?? process.cwd(), ".outpost"))
);
const directory = join(home, ".daemon");
export const record = join(directory, "daemon.json");
export const log = join(directory, "daemon.log");
export const secret = () => randomBytes(32).toString("hex");
// Binding the home stops a copied record from sending commands to the original home's daemon.
export const proof = (token: string, nonce: string) =>
  createHmac("sha256", token)
    .update(`${nonce}\n${realpathSync.native(home)}`)
    .digest("hex");

export function buildId() {
  const { size, mtimeMs } = statSync(new URL("./daemon.js", import.meta.url));
  return `${version}-${size}-${mtimeMs}`;
}

export type Daemon = { instance: string; port: number; pid: number; token: string; build: string };

export function privateDirectory(create: boolean) {
  if (create) mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = lstatSync(directory, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid()))
    throw new Error(`${directory} must be a private folder owned by you.`);
  if (process.getuid && info.mode & 0o077) chmodSync(directory, 0o700);
}

export function readPrivate(path: string, retries = 50): string | undefined {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077)))
    throw new Error(`Unsafe runtime file: ${path}`);
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return;
    // Windows refuses to open a file while another process is deleting it.
    if (process.platform !== "win32" || code !== "EPERM" || retries === 0) throw error;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    return readPrivate(path, retries - 1);
  }
}

export function readDaemon(): Daemon | undefined {
  const text = readPrivate(record);
  if (text === undefined) return;
  let state: Daemon;
  // A crash can leave a damaged record. Removing it is safe only once nothing runs, which people can see.
  const invalid = failure(
    "daemon-unavailable",
    `Outpost's runtime file is damaged: ${record}.`,
    "If Outpost isn't running, delete that file and retry."
  );
  try {
    state = JSON.parse(text);
  } catch {
    // A JSON parse error can quote the token.
    throw invalid;
  }
  if (
    !state ||
    typeof state.instance !== "string" ||
    typeof state.build !== "string" ||
    !Number.isSafeInteger(state.pid) ||
    state.pid < 1 ||
    !Number.isSafeInteger(state.port) ||
    state.port < 1 ||
    state.port > 65535 ||
    typeof state.token !== "string" ||
    !/^[a-f0-9]{64}$/.test(state.token)
  )
    throw invalid;
  return state;
}

export function ownsRecord({ instance }: Daemon) {
  try {
    return readDaemon()?.instance === instance;
  } catch {
    return false;
  }
}

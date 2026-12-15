import { isAbsolute, normalize } from "node:path";
import * as Schema from "effect/Schema";
import { containsAsciiControlCharacter } from "./path-safety.js";

/**
 * Pure name rules shared by command input and persisted state, so a record read from disk
 * is held to the same rules as the arguments that created it before it reaches a path or Git.
 */

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$)/i;

/** A complete SHA-1 or SHA-256 object name, never an abbreviation. */
export const COMMIT_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function isRepositoryId(id: string) {
  return (
    ID_PATTERN.test(id) &&
    !WINDOWS_RESERVED.test(id) &&
    !id.endsWith(".") &&
    !id.endsWith(".git") &&
    !id.endsWith(".lock")
  );
}

/** A ticket is also a folder and manifest file name, so it must be portable to Windows. */
export function isTicket(ticket: string) {
  return (
    ticket.length > 0 &&
    ticket.length <= 64 &&
    !ticket.startsWith(".") &&
    !/[\\/<>:"|?*]/.test(ticket) &&
    !containsAsciiControlCharacter(ticket) &&
    !/[ .]$/.test(ticket) &&
    !WINDOWS_RESERVED.test(ticket)
  );
}

/** Git's check-ref-format rules for refs/heads/<name>, without running Git. */
export function isBranchName(name: string) {
  if (name.length === 0 || name.length > 255 || name === "HEAD" || name === "@") return false;
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/") || name.endsWith("."))
    return false;
  if (/[\s~^:?*[\\]|\.\.|\/\/|@\{/.test(name) || containsAsciiControlCharacter(name)) return false;
  return name
    .split("/")
    .every((component) => !component.startsWith(".") && !component.endsWith(".lock"));
}

/** Persisted roots are absolute and already normalized, so joining a ticket cannot escape. */
export function isNormalizedAbsolutePath(value: string) {
  return (
    value.length > 0 &&
    !value.includes("\0") &&
    isAbsolute(value) &&
    normalize(value).replace(/[\\/]+$/, "") === value.replace(/[\\/]+$/, "")
  );
}

const named = (check: (value: string) => boolean, message: string) =>
  Schema.String.check(Schema.makeFilter((value) => (check(value) ? undefined : message)));

export const RepositoryIdSchema = named(isRepositoryId, "must be a valid repository id");
export const TicketSchema = named(isTicket, "must be a portable ticket name");
export const BranchNameSchema = named(isBranchName, "must be a valid branch name");
export const AbsolutePathSchema = named(
  isNormalizedAbsolutePath,
  "must be a normalized absolute path"
);
export const RemoteUrlSchema = named(
  (value) => value.length > 0 && !/\s/.test(value) && !containsAsciiControlCharacter(value),
  "must be a remote URL"
);

import { fileURLToPath, pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { git, gitResult } from "./git.js";
import { outpostError } from "./outpost-error.js";
import { containsAsciiControlCharacter, resolveCanonicalPath } from "./path-safety.js";

type RemoteUrl = {
  /** The URL Outpost stores and fetches from. Never contains credentials. */
  url: string;
  /** Comparison key: host and path for network remotes, the canonical path for file remotes. */
  key: string;
  /** Last path component without .git, the default repository id. */
  name: string;
};

const SCHEMES = new Set(["https", "http", "ssh", "git", "file"]);

function invalid(message: string) {
  // Never echo the URL: it may contain credentials.
  return outpostError("invalid-arguments", `Invalid remote URL: ${message}`);
}

function stripGit(value: string) {
  return value.replace(/\/+$/, "").replace(/\.git$/, "");
}

function finish(url: string, host: string, rawPath: string): RemoteUrl | undefined {
  const segments = stripGit(rawPath).split("/").filter(Boolean);
  const name = segments.at(-1);
  if (!name) return undefined;
  return { url, key: `${host.toLowerCase()}/${segments.join("/")}`, name };
}

function isWindowsDrivePath(value: string) {
  return /^[a-z]:[\\/]/i.test(value) || value.startsWith("\\\\");
}

/** Parses URL syntax. Returns undefined when `value` is not a URL, so callers treat it as a path. */
export function parseRemoteUrl(
  value: string
): Effect.Effect<RemoteUrl | undefined, ReturnType<typeof invalid>> {
  return Effect.suspend(() => {
    if (value.length === 0 || containsAsciiControlCharacter(value))
      return Effect.fail(invalid("it is empty or contains control characters."));
    // Local paths may contain spaces; URLs may not.
    if (isWindowsDrivePath(value)) return Effect.succeed(undefined);
    const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(value)?.[1]?.toLowerCase();
    const scp = /^(?:([^@/:]+)@)?(\[[^\]]+\]|[^/:]+):(.+)$/.exec(value);
    const urlLike =
      scheme !== undefined || (scp && !value.startsWith("/") && !value.startsWith("."));
    if (urlLike && /\s/.test(value)) return Effect.fail(invalid("it contains whitespace."));
    if (scheme) {
      if (!SCHEMES.has(scheme)) return Effect.fail(invalid(`unsupported scheme ${scheme}.`));
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        return Effect.fail(invalid("it could not be parsed."));
      }
      if (url.search || url.hash)
        return Effect.fail(invalid("query strings and fragments are not allowed."));
      if (url.password || ((scheme === "https" || scheme === "http") && url.username))
        return Effect.fail(
          invalid("it contains credentials. Use a Git credential helper or SSH keys instead.")
        );
      if (scheme === "file") {
        if (url.host) return Effect.fail(invalid("file URLs must name a local path."));
        let filePath: string;
        try {
          filePath = fileURLToPath(url);
        } catch {
          return Effect.fail(invalid("it does not name a local path."));
        }
        const result = finish(pathToFileURL(filePath).href, "file", stripGit(url.pathname));
        return result
          ? Effect.succeed({ ...result, key: `file:${stripGit(filePath)}` })
          : Effect.fail(invalid("it does not name a repository."));
      }
      const port = url.port ? `:${url.port}` : "";
      const result = finish(value, `${url.hostname}${port}`, url.pathname);
      return result
        ? Effect.succeed(result)
        : Effect.fail(invalid("it does not name a repository."));
    }
    // SCP-like syntax: [user@]host:path, where the colon precedes any slash.
    if (scp && urlLike) {
      const result = finish(value, scp[2] as string, (scp[3] as string).replace(/^\/+/, ""));
      return result
        ? Effect.succeed(result)
        : Effect.fail(invalid("it does not name a repository."));
    }
    return Effect.succeed(undefined);
  });
}

/**
 * Reads the fetch URL of one remote from an existing clone. The clone is only inspected:
 * Outpost does not depend on it afterwards. Local paths become absolute file URLs.
 */
export function discoverCloneRemote(clonePath: string, remoteName: string | undefined) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (!path.isAbsolute(clonePath))
      return yield* Effect.fail(
        outpostError("invalid-arguments", "A clone path must be absolute.")
      );
    if (!(yield* fs.exists(clonePath).pipe(Effect.orElseSucceed(() => false))))
      return yield* Effect.fail(
        outpostError(
          "invalid-arguments",
          `${clonePath} is neither a supported remote URL nor an existing clone. Pass an https, ssh or file:// URL, or the path of a local clone.`
        )
      );
    const gitDir = yield* gitResult(clonePath, [
      "rev-parse",
      "--is-bare-repository",
      "--absolute-git-dir",
    ]);
    if (gitDir.exitCode !== 0 || gitDir.stdoutTruncated)
      return yield* Effect.fail(
        outpostError("invalid-arguments", `${clonePath} is not a Git repository.`)
      );
    const remotes = (yield* git(clonePath, ["remote"])).split("\n").filter(Boolean);
    let selected = remoteName;
    if (selected === undefined) {
      if (remotes.length === 0)
        return yield* Effect.fail(
          outpostError(
            "invalid-arguments",
            `${clonePath} has no remotes. Pass the repository URL instead; use file:// for a local repository.`
          )
        );
      if (remotes.length > 1)
        return yield* Effect.fail(
          outpostError(
            "ambiguous-remote",
            `${clonePath} has several remotes (${remotes.join(", ")}). Pass --remote <name> to choose one.`
          )
        );
      selected = remotes[0] as string;
    } else if (!remotes.includes(selected)) {
      return yield* Effect.fail(
        outpostError("invalid-arguments", `${clonePath} has no remote named ${selected}.`)
      );
    }
    const raw = (yield* git(clonePath, ["remote", "get-url", "--", selected])).trim();
    const parsed = yield* parseRemoteUrl(raw);
    if (parsed) return { remote: selected, ...parsed };
    // A local path remote is relative to the clone's working tree, or its Git directory if bare.
    const anchor = gitDir.stdout.startsWith("true\n")
      ? gitDir.stdout.slice("true\n".length).trim()
      : (yield* git(clonePath, ["rev-parse", "--show-toplevel"])).trim();
    const target = yield* fs
      .realPath(path.resolve(anchor, raw))
      .pipe(
        Effect.mapError(() =>
          outpostError(
            "invalid-arguments",
            `Remote ${selected} of ${clonePath} points to a missing local path.`
          )
        )
      );
    const local = yield* parseRemoteUrl(pathToFileURL(target).href);
    if (!local)
      return yield* Effect.fail(invalid("the local remote path does not name a repository."));
    return { remote: selected, ...local };
  });
}

/**
 * File remotes are stored and compared by canonical path, so an alias of one repository
 * (a symlink, a junction or a Windows 8.3 short name) cannot be registered twice under
 * different ids. Missing paths canonicalize their existing ancestors. Network remotes are
 * unchanged and never contacted.
 */
export function canonicalRemote<T extends RemoteUrl>(remote: T) {
  return Effect.gen(function* () {
    if (!remote.url.startsWith("file:")) return remote;
    const canonical = yield* resolveCanonicalPath(fileURLToPath(remote.url)).pipe(
      Effect.orElseSucceed(() => fileURLToPath(remote.url))
    );
    const parsed = yield* parseRemoteUrl(pathToFileURL(canonical).href);
    return parsed ? { ...remote, ...parsed } : remote;
  });
}

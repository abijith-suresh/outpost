import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { git, gitResult } from "./git.js";
import { outpostError } from "./outpost-error.js";
import { containsAsciiControlCharacter, resolveCanonicalPath } from "./path-safety.js";

type RemoteUrl = {
  url: string;
  /** Comparison key: host and path for network remotes, the canonical path for file remotes. */
  key: string;
  name: string;
};

const SCHEMES = new Set(["https", "http", "ssh", "git", "file"]);

const URL_ACTION = "Pass an https, ssh or file:// URL, or the path of a local clone.";

function invalid(message: string) {
  // Never echo the URL: it may contain credentials.
  return outpostError("invalid-arguments", `Invalid remote URL: ${message}`, URL_ACTION);
}

const credentials = () =>
  outpostError(
    "invalid-arguments",
    "The URL contains a username or password.",
    "Remove them; Git uses your credential helper or SSH keys."
  );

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
        return Effect.fail(invalid("it isn't a valid URL."));
      }
      if (url.search || url.hash)
        return Effect.fail(invalid("query strings and fragments are not allowed."));
      if (url.password || ((scheme === "https" || scheme === "http") && url.username))
        return Effect.fail(credentials());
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
      // Also covers user:password@host/path and remote helpers such as https::<url>.
      if (/[?#]|^:|^[^/]*@/.test(scp[3]))
        return Effect.fail(
          outpostError(
            "invalid-arguments",
            "The address may contain a password or token.",
            "Use the form user@host:path."
          )
        );
      const result = finish(value, scp[2], scp[3]);
      return result
        ? Effect.succeed(result)
        : Effect.fail(invalid("it does not name a repository."));
    }
    return Effect.succeed(undefined);
  });
}

export function discoverCloneRemote(clonePath: string, remoteName: string | undefined) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!path.isAbsolute(clonePath))
      return yield* Effect.fail(
        outpostError("invalid-arguments", "A clone path must be absolute.", URL_ACTION)
      );
    if (!(yield* fs.exists(clonePath).pipe(Effect.orElseSucceed(() => false))))
      return yield* Effect.fail(
        outpostError("invalid-arguments", `${clonePath} is not a URL or a Git clone.`, URL_ACTION)
      );
    const gitDir = yield* gitResult(clonePath, [
      "rev-parse",
      "--is-bare-repository",
      "--absolute-git-dir",
    ]);
    if (gitDir.exitCode !== 0 || gitDir.stdoutTruncated)
      return yield* Effect.fail(
        outpostError("invalid-arguments", `${clonePath} isn't a Git repository.`, URL_ACTION)
      );
    const remotes = (yield* git(clonePath, ["remote"])).split("\n").filter(Boolean);
    let selected = remoteName;
    if (selected === undefined) {
      if (remotes.length === 0)
        return yield* Effect.fail(
          outpostError(
            "invalid-arguments",
            `${clonePath} has no remotes.`,
            "Pass the repository URL instead; use file:// for a local repository."
          )
        );
      if (remotes.length > 1)
        return yield* Effect.fail(
          outpostError(
            "ambiguous-remote",
            `${clonePath} has several remotes: ${remotes.join(", ")}.`,
            `Pass ${remotes.map((name) => `--remote ${name}`).join(" or ")}.`,
            { remotes }
          )
        );
      selected = remotes[0];
    } else if (!remotes.includes(selected)) {
      return yield* Effect.fail(
        outpostError(
          "invalid-arguments",
          `${clonePath} has no remote named ${selected}.`,
          remotes.length
            ? `Pass ${remotes.map((name) => `--remote ${name}`).join(" or ")}.`
            : "Pass the repository URL instead."
        )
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
            `Remote ${selected} of ${clonePath} points to a folder that doesn't exist.`,
            "Fix it with git remote set-url, or pass the URL instead."
          )
        )
      );
    const local = yield* parseRemoteUrl(pathToFileURL(target).href);
    if (!local)
      return yield* Effect.fail(invalid("the local remote path does not name a repository."));
    return { remote: selected, ...local };
  });
}

// Junctions, symlinks and Windows short names can all refer to one repository.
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

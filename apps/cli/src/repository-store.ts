import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type { Repository } from "./config.js";
import { git, gitResult, resolveCommit } from "./git.js";
import { asOutpostError, outpostError } from "./outpost-error.js";
import type { Input } from "./protocol.js";
import { validateWindowsGitPath } from "./windows-git-path.js";

/**
 * Each registered repository gets one Outpost-owned bare store, created lazily by the first
 * create and shared by every ticket. The store has a single `origin` remote with no fetch
 * refspec: Outpost fetches only the base branches it needs, into refs/remotes/origin/<base>.
 */
export function storePath(home: string, id: string) {
  return Effect.map(Path.Path, (path) => path.join(home, "repos", `${id}.git`));
}

type StoreOwner = Pick<Repository, "id" | "remoteUrl">;

// Explicit --git-dir prevents discovery from accepting a parent repository's config.
function verifyStore(store: string, repo: StoreOwner) {
  return Effect.gen(function* () {
    const config = yield* gitResult(store, [
      "--git-dir=.",
      "config",
      "--local",
      "--null",
      "--get-regexp",
      "^(core\\.bare|outpost\\.repository|remote\\.origin\\.url)$",
    ]);
    const entries = config.stdout.split("\0");
    const single = (key: string) => {
      // A valueless occurrence still counts toward uniqueness.
      const values = entries.filter((entry) => entry === key || entry.startsWith(`${key}\n`));
      return values.length === 1 ? values[0].slice(key.length + 1) : undefined;
    };
    if (
      config.exitCode !== 0 ||
      config.stdoutTruncated ||
      single("outpost.repository") !== repo.id ||
      !["true", "yes", "on", "1"].includes(single("core.bare")?.toLowerCase() ?? "")
    )
      return yield* Effect.fail(
        outpostError(
          "invalid-state",
          `${store} is not the Outpost store for ${repo.id}. Outpost will not use it.`
        )
      );
    if (single("remote.origin.url") !== repo.remoteUrl)
      return yield* Effect.fail(
        outpostError(
          "repo-exists",
          `${store} is a retained store for a different remote. Outpost will not repoint it.`,
          "Register this remote under another --id, or move the retained store aside after preserving its branches."
        )
      );
  });
}

export function inspectStore(home: string, repo: StoreOwner) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const store = yield* storePath(home, repo.id);
    if (!(yield* fs.exists(store))) return "absent" as const;
    yield* verifyStore(store, repo);
    return "ready" as const;
  }).pipe(Effect.mapError(asOutpostError("invalid-state")));
}

/** Initialize privately and prove the resulting config with Git before publishing the store. */
function initializeStore(store: string, repo: Repository) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* validateWindowsGitPath(store, "gitdir");
    const parent = dirname(store);
    yield* fs.makeDirectory(parent, { recursive: true });
    const temporary = yield* fs.makeTempDirectory({ directory: parent, prefix: "." });
    yield* Effect.gen(function* () {
      // URLs exclude controls. JSON quoting escapes backslashes and double quotes for Git.
      const config = `[outpost]\n\trepository = ${repo.id}\n[remote "origin"]\n\turl = ${JSON.stringify(repo.remoteUrl)}\n`;
      yield* fs.writeFileString(join(temporary, "config"), config, { flag: "wx" });
      yield* git(parent, ["init", "--quiet", "--bare", temporary]);
      yield* verifyStore(temporary, repo);
      if (yield* fs.exists(store))
        return yield* Effect.fail(
          outpostError("invalid-state", `${store} appeared during initialization.`)
        );
      yield* fs.rename(temporary, store);
    }).pipe(Effect.onError(() => fs.remove(temporary, { recursive: true }).pipe(Effect.ignore)));
  });
}

/** A file remote becomes the working directory of upload-pack, so it must fit the Windows budget. */
export function validateTransport(remoteUrl: string) {
  return remoteUrl.startsWith("file:")
    ? validateWindowsGitPath(fileURLToPath(remoteUrl), "cwd").pipe(
        Effect.mapError(asOutpostError("invalid-arguments"))
      )
    : Effect.void;
}

function fetchRemoteHead(store: string, repo: Repository) {
  return Effect.gen(function* () {
    const result = yield* gitResult(store, ["ls-remote", "--symref", "origin", "HEAD"]);
    if (result.exitCode !== 0)
      return yield* Effect.fail(
        outpostError(
          "fetch-failed",
          `Could not read the default branch of ${repo.id}: ${result.stderr}`
        )
      );
    const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(result.stdout)?.[1];
    if (!branch)
      return yield* Effect.fail(
        outpostError(
          "base-missing",
          `${repo.id} does not advertise a default branch. Pass --base or set one with outpost repo set ${repo.id} --base <branch>.`
        )
      );
    return branch;
  });
}

export function selectBase(home: string, repo: Repository, input: Input<"create">) {
  return Effect.gen(function* () {
    const store = yield* storePath(home, repo.id);
    const initialized = (yield* inspectStore(home, repo)) === "ready";
    const selected = input.base ?? repo.baseBranch;
    if (input.offline) {
      const missing = (detail: string) =>
        outpostError(
          "base-missing",
          `${repo.id} has no cached ${detail}. Run create online once, or pass a base fetched earlier.`
        );
      if (!initialized) return yield* Effect.fail(missing("refs yet"));
      let branch = selected;
      if (branch === undefined) {
        const head = yield* gitResult(store, [
          "symbolic-ref",
          "--quiet",
          "refs/remotes/origin/HEAD",
        ]);
        const prefix = "refs/remotes/origin/";
        if (head.exitCode !== 0 || head.stdoutTruncated || !head.stdout.startsWith(prefix))
          return yield* Effect.fail(missing("default branch"));
        branch = head.stdout.trim().slice(prefix.length);
      }
      const commit = yield* resolveCommit(store, `refs/remotes/origin/${branch}`);
      if (!commit) return yield* Effect.fail(missing(`base ${branch}`));
      return { branch, commit, fetched: false };
    }
    yield* validateTransport(repo.remoteUrl);
    if (!initialized) yield* initializeStore(store, repo);
    const branch = selected ?? (yield* fetchRemoteHead(store, repo));
    const commit = yield* fetchBranch(store, repo, branch);
    if (selected === undefined)
      yield* git(store, [
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        `refs/remotes/origin/${branch}`,
      ]);
    return { branch, commit, fetched: true };
  });
}

/** Fetches exactly one branch into its remote-tracking ref and returns the fetched commit. */
export function fetchBranch(store: string, repo: Pick<Repository, "id">, branch: string) {
  return Effect.gen(function* () {
    const result = yield* gitResult(store, [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-write-fetch-head",
      "--no-recurse-submodules",
      "origin",
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    ]);
    if (result.exitCode !== 0) {
      // Classify by exit status, not message text: 2 means the remote lacks the branch.
      const probe = yield* gitResult(store, [
        "ls-remote",
        "--exit-code",
        "origin",
        `refs/heads/${branch}`,
      ]);
      return yield* Effect.fail(
        probe.exitCode === 2
          ? outpostError(
              "base-missing",
              `Branch ${branch} does not exist on the remote of ${repo.id}.`
            )
          : outpostError(
              "fetch-failed",
              `Fetching ${branch} for ${repo.id} failed: ${result.stderr}`
            )
      );
    }
    const commit = yield* resolveCommit(store, `refs/remotes/origin/${branch}`);
    if (!commit)
      return yield* Effect.fail(
        outpostError("fetch-failed", `Fetching ${branch} for ${repo.id} recorded no commit.`)
      );
    return commit;
  });
}

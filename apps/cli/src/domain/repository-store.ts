import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { Repository } from "./config.js";
import { git, gitReason, gitResult, inStore, readRefTip } from "./git.js";
import { isBranchName } from "./names.js";
import { asOutpostError, outpostError } from "./outpost-error.js";
import { validateWindowsGitPath } from "./windows-git-path.js";

export function storePath(home: string, id: string) {
  return join(home, "repos", `${id}.git`);
}

type StoreOwner = Pick<Repository, "id" | "remoteUrl">;

function verifyStore(store: string, repo: StoreOwner) {
  return Effect.gen(function* () {
    const config = yield* gitResult(store, [
      ...inStore,
      "config",
      "--show-scope",
      "--null",
      "--get-regexp",
      "^(core\\.bare|outpost\\.repository|remote\\.origin\\.url)$",
    ]);
    const fields = config.stdout.split("\0");
    // Global settings prove nothing. Sparse checkout moves core.bare to the worktree scope.
    const entries = fields.filter((_, i) => /^(local|worktree)$/.test(fields[i - 1] ?? ""));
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
          `${store} isn't Outpost's local copy of ${repo.id}, so Outpost won't use it.`
        )
      );
    if (single("remote.origin.url") !== repo.remoteUrl)
      return yield* Effect.fail(
        outpostError(
          "repo-exists",
          `A local copy of ${repo.id} from a different URL is still at ${store}.`,
          "Pass a different --id, or save its branches and move that folder aside."
        )
      );
  });
}

export function inspectStore(home: string, repo: StoreOwner) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const store = storePath(home, repo.id);
    if (!(yield* fs.exists(store))) return "absent" as const;
    yield* verifyStore(store, repo);
    return "ready" as const;
  }).pipe(Effect.mapError(asOutpostError("invalid-state")));
}

function initializeStore(store: string, repo: Repository) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* validateWindowsGitPath(store, "gitdir");
    const parent = dirname(store);
    yield* fs.makeDirectory(parent, { recursive: true });
    const temporary = yield* fs.makeTempDirectory({ directory: parent });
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

/** Reads the remote's default branch through the local copy, without fetching. */
function readRemoteHead(store: string, repo: Pick<Repository, "id">) {
  return Effect.gen(function* () {
    const result = yield* gitResult(store, [...inStore, "ls-remote", "--symref", "origin", "HEAD"]);
    if (result.exitCode !== 0)
      return yield* Effect.fail(
        outpostError(
          "fetch-failed",
          `Couldn't reach the remote of ${repo.id}: ${gitReason(result.stderr)}.`
        )
      );
    const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(result.stdout)?.[1];
    return branch && isBranchName(branch) ? branch : undefined;
  });
}

/** The default branch as the remote names it now. Display only, so a failure is no error. */
export function refreshRemoteHead(store: string, repo: Pick<Repository, "id">) {
  return readRemoteHead(store, repo).pipe(Effect.orElseSucceed(() => undefined));
}

/** `base` is the explicit choice for this repository, if any. `head` is the default branch just seen. */
export function selectBase(
  home: string,
  repo: Repository,
  { base, offline }: { base?: string; offline: boolean }
) {
  return Effect.gen(function* () {
    const store = storePath(home, repo.id);
    const initialized = (yield* inspectStore(home, repo)) === "ready";
    const selected = base ?? repo.baseBranch;
    if (offline) {
      const missing = (message: string) =>
        outpostError("base-missing", message, "Run without --offline.");
      if (!initialized) return yield* Effect.fail(missing(`${repo.id} hasn't been fetched yet.`));
      let branch = selected;
      if (branch === undefined) {
        const head = yield* gitResult(store, [
          ...inStore,
          "symbolic-ref",
          "--quiet",
          "refs/remotes/origin/HEAD",
        ]);
        const prefix = "refs/remotes/origin/";
        if (head.exitCode !== 0 || head.stdoutTruncated || !head.stdout.startsWith(prefix))
          return yield* Effect.fail(
            missing(`${repo.id}'s default branch hasn't been fetched yet.`)
          );
        branch = head.stdout.trim().slice(prefix.length);
      }
      const commit = yield* readRefTip(store, `refs/remotes/origin/${branch}`);
      if (!commit)
        return yield* Effect.fail(
          outpostError(
            "base-missing",
            `${branch} hasn't been fetched for ${repo.id} yet.`,
            "Run without --offline, or pick a base fetched before."
          )
        );
      return { branch, commit, fetched: false, head: undefined };
    }
    if (!initialized) yield* initializeStore(store, repo);
    let head: string | undefined;
    if (selected === undefined) {
      head = yield* readRemoteHead(store, repo);
      if (!head)
        return yield* Effect.fail(
          outpostError(
            "base-missing",
            `The remote of ${repo.id} has no default branch.`,
            `Pass --base, or set one with outpost repo set ${repo.id} --base.`
          )
        );
    }
    const branch = selected ?? (head as string);
    const commit = yield* fetchBranch(store, repo, branch);
    head ??= yield* refreshRemoteHead(store, repo);
    if (selected === undefined)
      yield* git(store, [
        ...inStore,
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        `refs/remotes/origin/${branch}`,
      ]);
    return { branch, commit, fetched: true, head };
  });
}

export function fetchBranch(store: string, repo: Pick<Repository, "id">, branch: string) {
  return Effect.gen(function* () {
    const result = yield* gitResult(store, [
      ...inStore,
      "fetch",
      // Configured mappings could overwrite a local branch.
      "--refmap=",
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
        ...inStore,
        "ls-remote",
        "--exit-code",
        "origin",
        `refs/heads/${branch}`,
      ]);
      return yield* Effect.fail(
        probe.exitCode === 2
          ? outpostError("base-missing", `The remote of ${repo.id} has no branch ${branch}.`)
          : outpostError(
              "fetch-failed",
              `Couldn't fetch ${branch} for ${repo.id}: ${gitReason(result.stderr)}.`
            )
      );
    }
    const commit = yield* readRefTip(store, `refs/remotes/origin/${branch}`);
    if (!commit)
      return yield* Effect.fail(
        outpostError("fetch-failed", `Fetching ${branch} for ${repo.id} gave no commit.`)
      );
    return commit;
  });
}

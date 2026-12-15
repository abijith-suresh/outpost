import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { gitResult } from "./git.js";
import { isBranchName } from "./names.js";
import { asOutpostError, outpostError } from "./outpost-error.js";
import { validateTransport } from "./repository-store.js";

/**
 * Read-only questions to a registered remote, asked before any store exists. They read the
 * advertised refs only: nothing is cloned or fetched and no ref is written anywhere.
 */

/** Removes credentials Git may print from a rewritten URL (for example via insteadOf). */
function redact(text: string) {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@'"]+@/gi, "$1");
}

/** The first line of Git's stderr, for one short, actionable message. */
function gitReason(stderr: string) {
  const line = stderr
    .split("\n")
    .map((part) => part.trim())
    .find(Boolean);
  return line ? redact(line.replace(/^fatal:\s*/, "")).slice(0, 300) : "Git gave no reason";
}

/**
 * Runs `git ls-remote` against a remote URL from an empty temporary directory, so no
 * repository's local configuration around the caller applies. Output is bounded.
 */
function lsRemote(remoteUrl: string, args: ReadonlyArray<string>, maxOutputBytes: number) {
  return Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* validateTransport(remoteUrl);
      const cwd = yield* fs
        .makeTempDirectoryScoped({ prefix: "outpost-remote-" })
        .pipe(Effect.mapError(asOutpostError()));
      // Discovery stops at the temporary directory itself, which holds no repository.
      return yield* gitResult(cwd, ["ls-remote", ...args], {
        maxOutputBytes,
        env: { GIT_CEILING_DIRECTORIES: path.dirname(cwd) },
      });
    })
  );
}

const unreachable = (remote: string, stderr: string, doing: string) =>
  outpostError(
    "fetch-failed",
    `Could not reach ${remote} to ${doing}: ${gitReason(stderr)}.`,
    "Check the network and access to the remote, then retry. Nothing was changed."
  );

export type RemoteBranches = {
  /** Branch names under refs/heads, sorted. */
  branches: string[];
  /** The branch the remote HEAD names, or null when it advertises none. */
  head: string | null;
  /** True when the listing exceeded the output limit and holds only the first branches. */
  truncated: boolean;
};

/** Lists the remote's branches and its HEAD in one read-only request. */
export function listRemoteBranches(remoteUrl: string, label = "the remote") {
  return Effect.gen(function* () {
    const result = yield* lsRemote(
      remoteUrl,
      ["--symref", "--", remoteUrl, "HEAD", "refs/heads/*"],
      4 * 1024 * 1024
    );
    if (result.exitCode !== 0)
      return yield* Effect.fail(unreachable(label, result.stderr, "list its branches"));
    const lines = result.stdout.split("\n");
    // A truncated listing ends in a partial line, which is dropped rather than misread.
    if (result.stdoutTruncated) lines.pop();
    let head: string | null = null;
    const branches = new Set<string>();
    for (const line of lines) {
      const symref = /^ref: refs\/heads\/(.+)\tHEAD$/.exec(line);
      if (symref) {
        head = isBranchName(symref[1] as string) ? (symref[1] as string) : null;
        continue;
      }
      const ref = /^[0-9a-f]{40,64}\trefs\/heads\/(.+)$/.exec(line)?.[1];
      if (ref && isBranchName(ref)) branches.add(ref);
    }
    return {
      branches: [...branches].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      head,
      truncated: result.stdoutTruncated,
    } satisfies RemoteBranches;
  });
}

/**
 * Proves `branch` is a live head on the remote right now. A remote that cannot be reached
 * fails with fetch-failed; a reachable remote without the branch fails with base-missing.
 */
export function verifyRemoteBranch(remoteUrl: string, branch: string, label = "the remote") {
  return Effect.gen(function* () {
    const ref = `refs/heads/${branch}`;
    const result = yield* lsRemote(
      remoteUrl,
      ["--heads", "--exit-code", "--", remoteUrl, ref],
      256 * 1024
    );
    // Patterns match the tail of a ref, so only an exact line proves this branch exists.
    const exact =
      result.exitCode === 0 &&
      !result.stdoutTruncated &&
      result.stdout.split("\n").some((line) => {
        const [oid, name] = line.split("\t");
        return name === ref && /^[0-9a-f]{40,64}$/.test(oid ?? "");
      });
    if (exact) return;
    if (result.exitCode === 0 || result.exitCode === 2)
      return yield* Effect.fail(
        outpostError(
          "base-missing",
          `Branch ${branch} does not exist on ${label}. Nothing was changed.`,
          "Choose a branch the remote has, or leave the base unset to follow the remote HEAD."
        )
      );
    return yield* Effect.fail(unreachable(label, result.stderr, `check branch ${branch}`));
  });
}

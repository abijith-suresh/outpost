import path from "node:path";
import * as Effect from "effect/Effect";
import type { Data } from "../protocol.js";
import { ApplicationInvocation } from "./context.js";
import { gitReason, gitResult } from "./git.js";
import { COMMIT_HASH, isBranchName } from "./names.js";
import { outpostError } from "./outpost-error.js";
import { validateTransport } from "./repository-store.js";

// A surrounding repository's local Git configuration must not redirect a remote check.
function lsRemote(remoteUrl: string, args: ReadonlyArray<string>, maxOutputBytes: number) {
  return Effect.gen(function* () {
    yield* validateTransport(remoteUrl);
    const { home } = yield* ApplicationInvocation;
    return yield* gitResult(home, ["ls-remote", ...args], {
      maxOutputBytes,
      env: { GIT_CEILING_DIRECTORIES: path.dirname(home) },
    });
  });
}

const unreachable = (remote: string, stderr: string) =>
  outpostError("fetch-failed", `Couldn't reach ${remote}: ${gitReason(stderr)}.`);

const symbolicHead = (line: string) => /^ref: refs\/heads\/(.+)\tHEAD$/.exec(line)?.[1];

export function listRemoteBranches(remoteUrl: string, label = "the remote") {
  return Effect.gen(function* () {
    const result = yield* lsRemote(
      remoteUrl,
      ["--symref", "--", remoteUrl, "HEAD", "refs/heads/*"],
      4 * 1024 * 1024
    );
    if (result.exitCode !== 0) return yield* Effect.fail(unreachable(label, result.stderr));
    const lines = result.stdout.split("\n");
    // A truncated listing ends in a partial line, which is dropped rather than misread.
    if (result.stdoutTruncated) lines.pop();
    let head: string | null = null;
    const branches = new Set<string>();
    for (const line of lines) {
      const symref = symbolicHead(line);
      if (symref) {
        head = isBranchName(symref) ? symref : null;
        continue;
      }
      const [oid, name] = line.split("\t");
      if (!COMMIT_HASH.test(oid) || !name?.startsWith("refs/heads/")) continue;
      const ref = name.slice("refs/heads/".length);
      if (ref && isBranchName(ref)) branches.add(ref);
    }
    return {
      branches: [...branches].sort(),
      head,
      truncated: result.stdoutTruncated,
    } satisfies Data<"repo branches">;
  });
}

/**
 * One `ls-remote` proves the remote answers, reads its default branch and, when given,
 * checks that `branch` exists. Nothing is fetched.
 */
export function checkRemote(remoteUrl: string, label: string, branch?: string) {
  return Effect.gen(function* () {
    const ref = branch === undefined ? undefined : `refs/heads/${branch}`;
    const result = yield* lsRemote(
      remoteUrl,
      ["--symref", "--", remoteUrl, "HEAD", ...(ref ? [ref] : [])],
      256 * 1024
    );
    if (result.exitCode !== 0) return yield* Effect.fail(unreachable(label, result.stderr));
    const lines = result.stdout.split("\n");
    const head = lines.map(symbolicHead).find((name) => name !== undefined);
    // Patterns match the tail of a ref, so only an exact line proves this branch exists.
    if (
      ref &&
      (result.stdoutTruncated ||
        !lines.some((line) => {
          const [oid, name] = line.split("\t");
          return name === ref && COMMIT_HASH.test(oid);
        }))
    )
      return yield* Effect.fail(
        outpostError(
          "base-missing",
          `${label[0].toUpperCase()}${label.slice(1)} has no branch ${branch}.`,
          "Check the name, or leave the base out to use the remote's default branch."
        )
      );
    return { head: head && isBranchName(head) ? head : undefined };
  });
}

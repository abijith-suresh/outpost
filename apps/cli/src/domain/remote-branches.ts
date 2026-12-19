import path from "node:path";
import * as Effect from "effect/Effect";
import type { Data } from "../protocol.js";
import { ApplicationInvocation } from "./context.js";
import { gitResult } from "./git.js";
import { COMMIT_HASH, isBranchName } from "./names.js";
import { outpostError } from "./outpost-error.js";
import { validateTransport } from "./repository-store.js";

function gitReason(stderr: string) {
  const line = stderr.split("\n", 1)[0];
  return line ? line.replace(/^fatal:\s*/, "").slice(0, 300) : "Git gave no reason";
}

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

const unreachable = (remote: string, stderr: string, doing: string) =>
  outpostError(
    "fetch-failed",
    `Could not reach ${remote} to ${doing}: ${gitReason(stderr)}.`,
    "Check the network and access to the remote, then retry. Nothing was changed."
  );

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
      const symref = /^ref: refs\/heads\/(.+)\tHEAD$/.exec(line)?.[1];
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

export function verifyRemoteBranch(remoteUrl: string, branch: string, label: string) {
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
        return name === ref && COMMIT_HASH.test(oid);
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

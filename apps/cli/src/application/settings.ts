import { isAbsolute } from "node:path";
import * as Effect from "effect/Effect";
import { loadState, validateExtraInstructions, writeConfig } from "../config.js";
import { acquireHomeLock } from "../mutation-lock.js";
import { asOutpostError, outpostError } from "../outpost-error.js";
import { resolveCanonicalPath } from "../path-safety.js";
import type { Data, Input } from "../protocol.js";
import { validateWindowsGitPath } from "../windows-git-path.js";
import { renderAgentsMarkdown } from "../workspace-agents.js";
import { selectRepositories, workspaceBranch } from "./workspace-create.js";

export function showConfig(_input: Input<"config show">) {
  return Effect.gen(function* () {
    const { config, paths, initialized } = yield* loadState();
    return { ...config, ...paths, initialized } satisfies Data<"config show">;
  });
}

export function setConfig({ worktreesRoot }: Input<"config set">) {
  return Effect.gen(function* () {
    if (!isAbsolute(worktreesRoot) || worktreesRoot.includes("\0"))
      return yield* Effect.fail(
        outpostError("invalid-arguments", "worktreesRoot must be an absolute path.")
      );
    const root = yield* resolveCanonicalPath(worktreesRoot).pipe(
      Effect.mapError(asOutpostError("invalid-arguments"))
    );
    yield* validateWindowsGitPath(root, "cwd");
    yield* acquireHomeLock((yield* loadState()).home, "config set");
    const state = yield* loadState();
    const settings = {
      worktreesRoot: root,
      trustedWorktreesRoots: [...new Set([...state.config.trustedWorktreesRoots, root])],
    } satisfies Data<"config set">;
    yield* writeConfig(state, { ...state.config, ...settings });
    return settings;
  }).pipe(Effect.scoped, Effect.mapError(asOutpostError()));
}

export function setGuidance({ text }: Input<"guidance set">) {
  return Effect.gen(function* () {
    yield* validateExtraInstructions(text);
    yield* acquireHomeLock((yield* loadState()).home, "guidance set");
    const state = yield* loadState();
    yield* writeConfig(state, { ...state.config, extraInstructions: text });
    return { bytes: Buffer.byteLength(text) } satisfies Data<"guidance set">;
  }).pipe(Effect.scoped);
}

export function previewGuidance(input: Input<"guidance preview">) {
  return Effect.gen(function* () {
    const branch = yield* workspaceBranch(input);
    const state = yield* loadState();
    const repos = yield* selectRepositories(state, input);
    const members = repos.map((repo) => ({
      id: repo.id,
      base: input.base ?? repo.baseBranch ?? "HEAD",
    }));
    const content = renderAgentsMarkdown(
      { ticket: input.ticket, branch, members },
      state.config.extraInstructions
    );
    return { ticket: input.ticket, branch, content } satisfies Data<"guidance preview">;
  });
}

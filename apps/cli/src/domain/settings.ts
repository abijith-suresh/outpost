import { isAbsolute } from "node:path";
import * as Effect from "effect/Effect";
import type { Data, Input } from "../protocol.js";
import { loadForMutation, loadState, validateExtraInstructions, writeConfig } from "./config.js";
import { asOutpostError, outpostError } from "./outpost-error.js";
import { getCanonicalPortablePathKey, resolveCanonicalPath } from "./path-safety.js";
import { validateWindowsGitPath } from "./windows-git-path.js";
import { renderAgentsMarkdown } from "./workspace-agents.js";
import { selectRepositories, workspaceBranch } from "./workspace-create.js";

export function showConfig() {
  return Effect.gen(function* () {
    const { config, home, configFile, registryFile, initialized } = yield* loadState();
    return { ...config, home, configFile, registryFile, initialized } satisfies Data<"config show">;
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
    const state = yield* loadForMutation("config set");
    const key = yield* getCanonicalPortablePathKey(root);
    for (const existing of state.config.trustedWorktreesRoots)
      if (key.startsWith(`${yield* getCanonicalPortablePathKey(existing)}/`))
        return yield* Effect.fail(
          outpostError(
            "invalid-arguments",
            `Choose a folder outside ${existing}. Removing a ticket there could delete tickets nested inside it.`
          )
        );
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
    const state = yield* loadForMutation("guidance set");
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

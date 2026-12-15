import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { loadState, matchesTags, validateExtraInstructions, writeConfig } from "../config.js";
import { acquireHomeLock } from "../mutation-lock.js";
import { asOutpostError, outpostError } from "../outpost-error.js";
import { resolveCanonicalPath } from "../path-safety.js";
import { validateWindowsGitPath } from "../windows-git-path.js";
import { renderAgentsMarkdown } from "../workspace-agents.js";
import { validateTicket } from "../workspace-manifest.js";
import { invocationCwd } from "./context.js";
import { validateBranchName } from "./repositories.js";

export function showConfig() {
  return Effect.gen(function* () {
    const state = yield* loadState();
    return {
      ...state.config,
      home: state.home,
      initialized: state.initialized,
      configFile: state.paths.configFile,
      registryFile: state.paths.registryFile,
    };
  });
}

/** Changes the root for future workspaces. Earlier roots stay trusted for existing ones. */
export function setConfig(key: string, value: string) {
  return Effect.gen(function* () {
    const path = yield* Path.Path;
    if (key !== "worktreesRoot")
      return yield* Effect.fail(
        outpostError("invalid-arguments", `Unknown setting ${key}. Supported: worktreesRoot.`)
      );
    if (!path.isAbsolute(value) || value.includes("\0"))
      return yield* Effect.fail(
        outpostError("invalid-arguments", "worktreesRoot must be an absolute path.")
      );
    const root = yield* resolveCanonicalPath(value).pipe(
      Effect.mapError(asOutpostError("invalid-arguments"))
    );
    yield* validateWindowsGitPath(root, "cwd");
    const home = (yield* loadState()).home;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        yield* acquireHomeLock(home, "config set");
        const state = yield* loadState();
        const config = {
          ...state.config,
          worktreesRoot: root,
          trustedWorktreesRoots: state.config.trustedWorktreesRoots.includes(root)
            ? state.config.trustedWorktreesRoots
            : [...state.config.trustedWorktreesRoots, root],
        };
        yield* writeConfig(state, config);
        return { key, value: root, trustedWorktreesRoots: config.trustedWorktreesRoots };
      })
    );
  });
}

/** Extra instructions apply to AGENTS.md of future workspaces only. */
export function setGuidance(file: string | undefined) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* invocationCwd;
    const text =
      file === undefined
        ? ""
        : yield* fs
            .readFileString(path.resolve(cwd, file))
            .pipe(Effect.mapError(asOutpostError("invalid-arguments")));
    return { extraInstructions: text, ...(yield* setExtraInstructions(text)) };
  });
}

/** Sets extra instruction text for future workspace guidance. An empty string clears it. */
export function setExtraInstructions(text: string) {
  return Effect.gen(function* () {
    yield* validateExtraInstructions(text);
    const home = (yield* loadState()).home;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        yield* acquireHomeLock(home, "guidance set");
        const state = yield* loadState();
        yield* writeConfig(state, { ...state.config, extraInstructions: text });
        return { bytes: Buffer.byteLength(text, "utf8") };
      })
    );
  });
}

export type PreviewRequest = {
  ticket: string;
  repos: readonly string[];
  tags: readonly string[];
  type?: string;
  branch?: string;
  base?: string;
};

/** Renders the AGENTS.md a create would write, without network access or writes. */
export function previewGuidance(request: PreviewRequest) {
  return Effect.gen(function* () {
    yield* validateTicket(request.ticket);
    if (request.branch !== undefined && request.type !== undefined)
      return yield* Effect.fail(
        outpostError("invalid-arguments", "Pass either --type or --branch.")
      );
    const branch = request.branch ?? `${request.type ?? "feat"}/${request.ticket}`;
    yield* validateBranchName(branch);
    const state = yield* loadState();
    for (const id of request.repos)
      if (!state.registry.repositories.some((repo) => repo.id === id))
        return yield* Effect.fail(
          outpostError("repo-missing", `Repository ${id} is not registered.`)
        );
    const repos = (
      request.repos.length > 0
        ? state.registry.repositories.filter((repo) => request.repos.includes(repo.id))
        : state.registry.repositories
    ).filter((repo) => matchesTags(repo, request.tags));
    if (repos.length === 0)
      return yield* Effect.fail(
        outpostError("invalid-arguments", "No registered repository matches the selection.")
      );
    const content = renderAgentsMarkdown(
      {
        ticket: request.ticket,
        branch,
        members: repos.map((repo) => ({
          id: repo.id,
          base: request.base ?? repo.baseBranch ?? "HEAD",
        })),
      },
      state.config.extraInstructions
    );
    return { ticket: request.ticket, branch, content };
  });
}

import { realpathSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { readSkillPreference } from "../config.js";
import {
  type CapturedProcess,
  runBinaryCaptured,
  runEntryCaptured,
  runToolchain,
  runToolchainInherited,
} from "../npm-process.js";
import { outpostError } from "../outpost-error.js";
import type { ResultData } from "../result-schemas.js";

export const PACKAGE_NAME = "@abijith-suresh/outpost";
export const BINARY_NAME = "outpost";

export type UpdateChannel = "dev" | "stable";
type UpdateData = ResultData["update"];
type UpdateCode = NonNullable<UpdateData["code"]>;

/** A prerelease build (`-dev.<stamp>.<run>`) tracks the dev channel. */
export function inferChannel(version: string): UpdateChannel {
  return version.includes("-dev.") ? "dev" : "stable";
}

export function distTag(channel: UpdateChannel): string {
  return channel === "dev" ? "dev" : "latest";
}

/** Registry placeholders such as `0.0.0` and `0.0.0-0` mean no usable release exists yet. */
export function isPlaceholderVersion(version: string): boolean {
  return version === "0.0.0" || version.startsWith("0.0.0-");
}

/** Strict semver (no `v` prefix, no build metadata) for untrusted registry output. */
export const STRICT_SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?$/;

type ParsedVersion = { core: number[]; prerelease: string[] };

function parseVersion(version: string): ParsedVersion | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    version.trim()
  );
  if (!match) return undefined;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

export function isValidVersion(version: string): boolean {
  return STRICT_SEMVER.test(version);
}

/** Semver precedence: core first, then prerelease identifiers, build metadata ignored. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return a < b ? -1 : a > b ? 1 : 0;
  for (let index = 0; index < 3; index++) {
    const diff = (left.core[index] ?? 0) - (right.core[index] ?? 0);
    if (diff !== 0) return diff;
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;
  for (let index = 0; index < Math.max(left.prerelease.length, right.prerelease.length); index++) {
    const x = left.prerelease[index];
    const y = right.prerelease[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) return diff;
    } else if (xNumeric !== yNumeric) {
      return xNumeric ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

function pathApi(platform: NodeJS.Platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

/** True when the running package is the global npm install under `npm root -g`. */
export function isGlobalNpmInstall(
  packageRoot: string,
  globalRoot: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const api = pathApi(platform);
  const normalize = (value: string) => {
    const resolved = api.resolve(value);
    return platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const root = normalize(globalRoot);
  const pkg = normalize(packageRoot);
  const relative = api.relative(root, pkg);
  if (!relative || relative.startsWith("..")) return false;
  const [scope, name] = relative.split(api.sep);
  return scope === "@abijith-suresh" && name === "outpost";
}

export function newBinaryCandidates(
  globalRoot: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  const api = pathApi(platform);
  if (platform === "win32") return [api.join(api.dirname(globalRoot), "outpost.cmd")];
  const candidates =
    api.basename(globalRoot) === "node_modules"
      ? [api.join(api.dirname(api.dirname(globalRoot)), "bin", BINARY_NAME)]
      : [
          api.join(globalRoot, "bin", BINARY_NAME),
          api.join(api.dirname(globalRoot), "bin", BINARY_NAME),
        ];
  return [...new Set(candidates)];
}

function defaultPackageRoot(): string {
  return realpathOf(fileURLToPath(new URL("../../", import.meta.url)));
}

function realpathOf(value: string): string {
  try {
    return realpathSync(value);
  } catch {
    return path.resolve(value);
  }
}

/**
 * `--check` exits 0 unless the lookup itself failed; a failed skill refresh
 * after a successful update is a warning (exit 0), not an error.
 */
export function updateExitCode(data: Pick<UpdateData, "code" | "check">): 0 | 1 {
  if (data.code === "update-check-failed") return 1;
  return data.code && !data.check && data.code !== "skill-refresh-failed" ? 1 : 0;
}

export type UpdateRequest = {
  version: string;
  channel?: string;
  check?: boolean;
  asJson?: boolean;
  packageRoot?: string;
  home?: string;
};

const captured = (run: () => Promise<CapturedProcess>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) => error as Error,
  }).pipe(
    Effect.catch((error) => Effect.succeed({ exitCode: -1, stdout: "", stderr: error.message }))
  );

export function runUpdate(request: UpdateRequest) {
  return Effect.gen(function* () {
    const from = request.version;
    const asJson = request.asJson ?? false;
    const explicit = request.channel !== undefined;
    if (explicit && request.channel !== "dev" && request.channel !== "stable")
      return yield* Effect.fail(
        outpostError(
          "invalid-arguments",
          `Unknown update channel ${JSON.stringify(request.channel)}. Expected dev or stable.`
        )
      );
    const channel: UpdateChannel = explicit
      ? (request.channel as UpdateChannel)
      : inferChannel(from);
    let managerStopped = false;
    const result = (overrides: Partial<UpdateData>): UpdateData => ({
      channel,
      from,
      to: null,
      check: request.check ?? false,
      updateAvailable: false,
      installMethod: "unknown",
      updated: false,
      skillRefreshed: false,
      managerStopped,
      reportedVersion: null,
      ...overrides,
    });
    const noteFailure = (processResult: CapturedProcess) => {
      const detail = (processResult.stderr || processResult.stdout).trim();
      return asJson && detail
        ? Console.error(detail)
        : Console.error(detail ? `outpost update: ${detail}` : "outpost update failed.");
    };

    const preference = yield* Effect.option(readSkillPreference(request.home));
    const skillInstalled = Option.isSome(preference) && preference.value?.choice === "installed";

    const view = yield* captured(() =>
      runToolchain("npm", ["view", `${PACKAGE_NAME}@${distTag(channel)}`, "version"], {
        timeoutMs: 120_000,
      })
    );
    if (view.exitCode !== 0) {
      yield* noteFailure(view);
      return result({ code: "update-check-failed" satisfies UpdateCode });
    }
    const target = (
      view.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean) ?? ""
    ).trim();
    if (!target || !isValidVersion(target)) {
      yield* noteFailure(view);
      return result({ code: "update-check-failed" satisfies UpdateCode });
    }
    // Install-method detection is read-only, so `--check` can report it for
    // any install method and an actual update can refuse before changing so.
    const rootResult = yield* captured(() =>
      runToolchain("npm", ["root", "-g"], { timeoutMs: 60_000 })
    );
    const globalRoot = rootResult.stdout.trim();
    const packageRoot = realpathOf(request.packageRoot ?? defaultPackageRoot());
    const resolvedGlobalRoot = globalRoot ? realpathOf(globalRoot) : "";
    const installMethod: UpdateData["installMethod"] =
      rootResult.exitCode === 0 && globalRoot && isGlobalNpmInstall(packageRoot, resolvedGlobalRoot)
        ? "global-npm"
        : "unsupported";

    const comparison = compareVersions(target, from);
    const placeholder = isPlaceholderVersion(target);
    const updateAvailable = !placeholder && (comparison > 0 || (comparison < 0 && explicit));
    if (comparison === 0) return result({ to: target, updateAvailable: false, installMethod });
    const refusal: UpdateCode | undefined = placeholder
      ? "no-stable-release"
      : comparison < 0 && !explicit
        ? "downgrade"
        : installMethod !== "global-npm"
          ? "unsupported-install"
          : undefined;
    if (refusal) {
      if (rootResult.exitCode !== 0 && refusal === "unsupported-install")
        yield* noteFailure(rootResult);
      return result({ to: target, updateAvailable, installMethod, code: refusal });
    }
    if (request.check) return result({ to: target, updateAvailable, installMethod });

    // Stop the on-demand manager exactly as `outpost ui stop` does.
    const stopped = yield* Effect.tryPromise({
      try: async (): Promise<
        { outcome: "not-running" | "stopped" | "finishing" } | { error: string }
      > => {
        try {
          const ui = await import("../manager/ui.js");
          return { outcome: await ui.stopManager(request.home ?? ui.selectedHome()) };
        } catch (error) {
          return { error: error instanceof Error ? error.message : String(error) };
        }
      },
      catch: (error) => error as Error,
    });
    if ("error" in stopped) {
      yield* Console.error(
        `outpost update: could not stop the Outpost UI cleanly (${stopped.error}). Run outpost ui stop, then run update again.`
      );
      return result({
        to: target,
        updateAvailable,
        installMethod,
        code: "manager-stop-failed" satisfies UpdateCode,
      });
    }
    if (stopped.outcome === "finishing") {
      yield* Console.error(
        "outpost update: the Outpost UI is still finishing an active action, so nothing was changed. Run outpost ui stop, then run update again when it has stopped."
      );
      return result({
        to: target,
        updateAvailable,
        installMethod,
        code: "manager-stop-failed" satisfies UpdateCode,
      });
    }
    if (stopped.outcome === "stopped") {
      managerStopped = true;
      if (!asJson) yield* Console.log("Stopped the Outpost UI.");
    }

    const fs = yield* FileSystem.FileSystem;
    const entryPath = path.join(resolvedGlobalRoot, "@abijith-suresh", "outpost", "dist", "cli.js");

    // After a failed install/verify: say whether the UI was stopped, restart
    // it when the previous binary still answers, and give the exact recovery.
    const recoverAfterFailure = (kind: "install" | "verify") =>
      Effect.gen(function* () {
        const old = yield* captured(() =>
          runEntryCaptured(entryPath, ["--version"], { timeoutMs: 30_000 })
        );
        const answers = old.exitCode === 0;
        let relaunched = false;
        if (answers && managerStopped) {
          relaunched = yield* Effect.tryPromise({
            try: async () => {
              const ui = await import("../manager/ui.js");
              await ui.ensureManager(request.home ?? ui.selectedHome(), 0);
              return true;
            },
            catch: () => new Error("manager relaunch failed"),
          }).pipe(Effect.catch(() => Effect.succeed(false)));
        }
        const reportedLine = old.stdout.trim().split(/\r?\n/)[0]?.trim() ?? "";
        const reportedVersion = answers && isValidVersion(reportedLine) ? reportedLine : null;
        const recoveryVersion = kind === "verify" ? target : (reportedVersion ?? from);
        const headline =
          kind === "install"
            ? `npm install of ${target} failed`
            : `installed ${target} but verification failed`;
        const state = !managerStopped
          ? "The Outpost UI was not running."
          : relaunched
            ? "The Outpost UI was stopped and restarted."
            : answers
              ? "The Outpost UI was stopped; the previous outpost binary still answers --version but the UI could not be restarted."
              : "The Outpost UI was stopped and the previous outpost binary could not be verified.";
        yield* Console.error(
          `outpost update: ${headline}. ${state} Recovery command: npm install -g ${PACKAGE_NAME}@${recoveryVersion}`
        );
        return reportedVersion;
      });

    const installArgs = ["install", "-g", `${PACKAGE_NAME}@${target}`];
    const install = yield* asJson
      ? captured(() => runToolchain("npm", installArgs, { timeoutMs: 600_000 }))
      : captured(() => runToolchainInherited("npm", installArgs, { timeoutMs: 600_000 }));
    if (install.exitCode !== 0) {
      if (asJson) yield* noteFailure(install);
      const reportedVersion = yield* recoverAfterFailure("install");
      return result({
        to: target,
        updateAvailable,
        installMethod,
        reportedVersion,
        code: "install-failed" satisfies UpdateCode,
      });
    }

    // Verify the JS entry with this Node (no shell), and check the shim users
    // actually invoke exists (and answers, on platforms that can run it
    // without a shell).
    let shimPath: string | undefined;
    for (const candidate of newBinaryCandidates(resolvedGlobalRoot)) {
      if (yield* fs.exists(candidate)) {
        shimPath = candidate;
        break;
      }
    }
    const entryExists = yield* fs.exists(entryPath);
    const verified = entryExists
      ? yield* captured(() => runEntryCaptured(entryPath, ["--version"], { timeoutMs: 60_000 }))
      : { exitCode: -1, stdout: "", stderr: "installed entry point is missing" };
    const verifiedVersion = verified.stdout.trim().split(/\r?\n/)[0]?.trim() ?? "";
    let shimOk = shimPath !== undefined;
    if (shimPath && process.platform !== "win32") {
      const shim = yield* captured(() =>
        runBinaryCaptured(shimPath as string, ["--version"], { timeoutMs: 60_000 })
      );
      shimOk =
        shim.exitCode === 0 && (shim.stdout.trim().split(/\r?\n/)[0]?.trim() ?? "") === target;
    }
    if (!entryExists || verified.exitCode !== 0 || verifiedVersion !== target || !shimOk) {
      if (asJson && entryExists) yield* noteFailure(verified);
      const reportedVersion = yield* recoverAfterFailure("verify");
      return result({
        to: target,
        updateAvailable,
        installMethod,
        updated: true,
        reportedVersion,
        code: "verify-failed" satisfies UpdateCode,
      });
    }

    let skillRefreshed = false;
    if (skillInstalled) {
      const refresh = yield* captured(() =>
        runEntryCaptured(entryPath, ["skill", "install"], { timeoutMs: 300_000 })
      );
      if (refresh.exitCode !== 0) {
        yield* Console.error(
          "outpost update: the agent skill could not be refreshed for the new version. Run outpost skill install."
        );
        return result({
          to: target,
          updateAvailable,
          installMethod,
          updated: true,
          skillRefreshed: false,
          code: "skill-refresh-failed" satisfies UpdateCode,
        });
      }
      skillRefreshed = true;
    }
    return result({ to: target, updateAvailable, installMethod, updated: true, skillRefreshed });
  });
}

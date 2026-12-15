import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { WARM_RUNTIME_ENV } from "./manager/runtime.js";

export type Toolchain = "npm" | "npx";

export type ToolchainInvocation = {
  command: string;
  args: readonly string[];
  shell: boolean;
};

export type ToolchainResolution = {
  platform?: NodeJS.Platform;
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  exists?: (candidate: string) => boolean;
};

/** Path functions for `platform`, so Windows resolution is testable anywhere. */
export function pathApi(platform: NodeJS.Platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

/** Directories on PATH, in order. */
function toolchainShimDirs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  const api = pathApi(platform);
  const dirs = (env.PATH ?? "")
    .split(platform === "win32" ? ";" : ":")
    .filter((dir) => dir.length > 0);
  return dirs.map((dir) => (dir === "." ? api.resolve(dir) : dir));
}

function shimCandidates(dir: string, kind: Toolchain, platform: NodeJS.Platform): string[] {
  const api = pathApi(platform);
  if (platform === "win32")
    return [api.join(dir, `${kind}.cmd`), api.join(dir, `${kind}.exe`), api.join(dir, kind)];
  return [api.join(dir, kind)];
}

/**
 * The JS entry shipped next to a real npm installation, relative to wherever
 * its shim lives on PATH. Running it with this Node needs no shell at all,
 * so paths and arguments with spaces or shell metacharacters stay inert.
 */
function npmCliCandidates(
  shimDir: string,
  kind: Toolchain,
  platform: NodeJS.Platform = process.platform
): string[] {
  const api = pathApi(platform);
  const script = `${kind}-cli.js`;
  if (platform === "win32")
    return [
      api.join(shimDir, "node_modules", "npm", "bin", script),
      api.join(shimDir, "..", "lib", "node_modules", "npm", "bin", script),
    ];
  return [
    api.join(shimDir, "..", "lib", "node_modules", "npm", "bin", script),
    api.join(shimDir, "node_modules", "npm", "bin", script),
  ];
}

/**
 * Fallback `.cmd` shell spawn is only allowed with fully validated args:
 * no whitespace (cmd.exe would split the argument) and no shell syntax.
 */
export function isSafeShellArgument(value: string): boolean {
  return (
    value.length > 0 && !/\s/u.test(value) && !/[%^&|<>"]/u.test(value) && !/[\r\n\0]/u.test(value)
  );
}

/**
 * Resolve how to run npm/npx. Preference: this Node running the `*-cli.js`
 * that ships next to the PATH shim (no shell). Fallback: the bare shim name
 * (POSIX spawns it directly; Windows uses `.cmd` with a shell only after
 * every argument passes `isSafeShellArgument`, and throws otherwise).
 */
export function toolchainInvocation(
  kind: Toolchain,
  args: readonly string[],
  options: ToolchainResolution = {}
): ToolchainInvocation {
  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  const api = pathApi(platform);
  for (const dir of toolchainShimDirs(platform, env)) {
    const hasShim = shimCandidates(dir, kind, platform).some((candidate) => exists(candidate));
    if (!hasShim) continue;
    for (const cli of npmCliCandidates(dir, kind, platform)) {
      const resolved = api.resolve(cli);
      if (exists(resolved)) return { command: execPath, args: [resolved, ...args], shell: false };
    }
    break;
  }
  if (platform === "win32") {
    const unsafe = args.find((arg) => !isSafeShellArgument(arg));
    if (unsafe !== undefined)
      throw new Error(
        `Refusing to run ${kind}.cmd through a shell with an unsafe argument: ${JSON.stringify(unsafe)}`
      );
    return { command: `${kind}.cmd`, args, shell: true };
  }
  return { command: kind, args, shell: false };
}

/** Invocation for an installed binary path (an `.cmd` shim on Windows). */
export function binaryInvocation(
  binary: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform
): ToolchainInvocation {
  return {
    command: binary,
    args,
    shell: platform === "win32" && binary.toLowerCase().endsWith(".cmd"),
  };
}

export type CapturedProcess = { exitCode: number; stdout: string; stderr: string };

/**
 * Runs a child and always resolves: a failure to resolve or spawn it, an error event or a
 * timeout is exit code -1 with the reason in stderr. Inherited output is not captured.
 */
function spawnProcess(
  invocation: () => ToolchainInvocation,
  timeoutMs: number,
  inherit = false
): Promise<CapturedProcess> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    const env = { ...process.env };
    delete env[WARM_RUNTIME_ENV];
    try {
      const { command, args, shell } = invocation();
      child = spawn(command, [...args], {
        shell,
        windowsHide: true,
        env,
        stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({
        exitCode: -1,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: CapturedProcess) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 1_000).unref();
      finish({ exitCode: -1, stdout, stderr: `${stderr}\nTimed out.`.trim() });
    }, timeoutMs);
    timer.unref();
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) =>
      finish({ exitCode: -1, stdout, stderr: `${stderr}\n${error.message}`.trim() })
    );
    child.on("close", (code) => finish({ exitCode: code ?? -1, stdout, stderr }));
  });
}

/** Runs npm or npx, capturing output unless `inherit` hands the terminal to it. */
export function runToolchain(
  kind: Toolchain,
  args: readonly string[],
  timeoutMs: number,
  inherit = false
): Promise<CapturedProcess> {
  return spawnProcess(() => toolchainInvocation(kind, args), timeoutMs, inherit);
}

/** Runs an installed binary or `.cmd` shim, capturing output. */
export function runBinary(
  binary: string,
  args: readonly string[],
  timeoutMs: number
): Promise<CapturedProcess> {
  return spawnProcess(() => binaryInvocation(binary, args), timeoutMs);
}

/** Runs a JS entry point (e.g. an installed `dist/cli.js`) with this Node, never via a shell. */
export function runEntry(
  entry: string,
  args: readonly string[],
  timeoutMs: number
): Promise<CapturedProcess> {
  return spawnProcess(
    () => ({ command: process.execPath, args: [entry, ...args], shell: false }),
    timeoutMs
  );
}

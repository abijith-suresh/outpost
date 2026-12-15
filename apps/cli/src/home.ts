import path from "node:path";

/**
 * The selected Outpost home: OUTPOST_HOME when set and non-empty, otherwise `.outpost` in the
 * user's home directory. A relative value resolves against `cwd`.
 */
export function selectedHome(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd()
): string {
  return path.resolve(
    cwd,
    env.OUTPOST_HOME || path.join(env.HOME ?? env.USERPROFILE ?? cwd, ".outpost")
  );
}

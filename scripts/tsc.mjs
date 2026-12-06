import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execOrRun, isTruthyEnv, LOCAL_CONCURRENCY } from "./check-lock.mjs";

export function buildTscArgs(args, env = process.env) {
  if (isTruthyEnv(env.CI) || args.includes("--singleThreaded")) return args;
  const cap = String(LOCAL_CONCURRENCY);
  if (args.includes("--build") || args.includes("-b")) {
    return [...args, "--checkers", cap, "--builders", cap];
  }
  return [...args, "--checkers", cap];
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  // The CLI uses TypeScript 7. The manager and website use TypeScript 6,
  // which runs its checker on one thread and does not accept these flags.
  const require = createRequire(new URL("../apps/cli/package.json", import.meta.url));
  const tsc = join(dirname(require.resolve("typescript/package.json")), "bin", "tsc");
  process.exit(await execOrRun(process.execPath, [tsc, ...buildTscArgs(process.argv.slice(2))]));
}

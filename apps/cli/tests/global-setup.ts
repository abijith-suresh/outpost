import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Process-level tests run the compiled CLI, so compile it once per run. */
export default function setup() {
  const require = createRequire(import.meta.url);
  const cliRoot = fileURLToPath(new URL("..", import.meta.url));
  execFileSync(
    process.execPath,
    [
      path.join(path.dirname(require.resolve("typescript/package.json")), "bin", "tsc"),
      "-p",
      path.join(cliRoot, "tsconfig.json"),
    ],
    { cwd: cliRoot, stdio: "pipe" }
  );
}

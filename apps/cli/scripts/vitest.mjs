import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

import { runNpm } from "../../../scripts/npm-command.mjs";

runNpm(["run", "build"], { stdio: "inherit" });
const require = createRequire(import.meta.url);
await import(new URL("./vitest.mjs", pathToFileURL(require.resolve("vitest/package.json"))).href);

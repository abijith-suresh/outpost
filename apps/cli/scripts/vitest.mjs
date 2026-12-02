import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
await import(new URL("./vitest.mjs", pathToFileURL(require.resolve("vitest/package.json"))).href);

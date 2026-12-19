import { runNpm } from "../../../scripts/npm-command.mjs";

runNpm(["run", "build"], { stdio: "inherit" });
await import(new URL("./vitest.mjs", import.meta.resolve("vitest/package.json")));

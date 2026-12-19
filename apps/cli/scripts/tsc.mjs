import { availableParallelism } from "node:os";

if (!process.env.CI) process.argv.push("--checkers", String(Math.min(4, availableParallelism())));
await import(new URL("./bin/tsc", import.meta.resolve("typescript/package.json")));

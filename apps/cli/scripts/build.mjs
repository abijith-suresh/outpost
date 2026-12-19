import { chmodSync, cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { build } from "rolldown";

const require = createRequire(import.meta.url);
const { version } = require("../package.json");

async function bundle(input, file) {
  await build({
    input,
    platform: "node",
    transform: { define: { OUTPOST_VERSION: JSON.stringify(version) } },
    output: { file, format: "es", minify: true },
  });
}

const clientOnly = process.argv.includes("--client");
if (!clientOnly) rmSync("dist", { recursive: true, force: true });
await bundle("src/client/cli.ts", "dist/cli.js");
chmodSync("dist/cli.js", 0o755);
if (!clientOnly) {
  await bundle("src/daemon/main.ts", "dist/daemon.js");
  cpSync("../manager/dist", "dist/ui", { recursive: true });
  const licenses = [
    "@effect/platform-node",
    "@effect/platform-node-shared",
    "effect",
    "solid-js",
  ].map((name) => {
    const file = require.resolve(`${name}/package.json`);
    return `${name} ${require(file).version}\n\n${readFileSync(join(dirname(file), "LICENSE"), "utf8")}`;
  });
  for (const font of ["IBM-Plex", "Instrument-Serif"]) {
    licenses.push(readFileSync(`../../packages/design/fonts/LICENSE-${font}.txt`, "utf8"));
  }
  writeFileSync("dist/THIRD-PARTY-LICENSES.txt", licenses.join("\n\n"));
}

// Fails when manager CSS uses a raw colour outside a :root token block.
// Colours belong in @outpost/design; the manager maps them to roles in :root.
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../src/", import.meta.url));
const RAW = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i;
const IGNORED =
  /\/\*[\s\S]*?\*\/|url\(\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^)]*)\s*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gi;

async function* cssFiles(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* cssFiles(path);
    else if (entry.name.endsWith(".css")) yield path;
  }
}

function problems(css) {
  const found = [];
  const text = css.replace(IGNORED, (match) => match.replace(/[^\n]/g, " "));
  const stack = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char !== "{" && char !== "}" && char !== ";") continue;
    const chunk = text.slice(start, i);
    if (char === "{") stack.push(chunk.trim());
    else if (stack.at(-1) !== ":root") {
      // A declaration: only its value can hold a colour, never a selector.
      const value = /^[\s]*[\w-]+\s*:([\s\S]*)$/.exec(chunk)?.[1];
      if (value && RAW.test(value)) {
        const line =
          text.slice(0, start).split("\n").length + (chunk.match(/^\s*/)[0].split("\n").length - 1);
        found.push({ line, text: chunk.trim() });
      }
    }
    if (char === "}") stack.pop();
    start = i + 1;
  }
  return found;
}

let failed = false;
for await (const file of cssFiles(root)) {
  for (const { line, text } of problems(await readFile(file, "utf8"))) {
    failed = true;
    process.stderr.write(
      `${relative(process.cwd(), file)}:${line}: raw colour outside :root: ${text}\n`
    );
  }
}
if (failed) {
  process.stderr.write("Use a token from @outpost/design or the manager's :root block.\n");
  process.exit(1);
}

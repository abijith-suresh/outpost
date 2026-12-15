import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ASSET_FILES } from "./asset-map.js";
import type { Asset } from "./server.js";

/** Build-owned bundled assets, verified against the digests recorded at build time. */
export async function loadAssets() {
  const root = await fs.realpath(fileURLToPath(new URL("./", import.meta.url)));
  const assets = new Map<string, Asset>();
  let size = 0;
  for (const item of ASSET_FILES) {
    if (item.path !== "index.html" && !/^assets\/[A-Za-z0-9_-]+\.(?:js|css|woff2)$/.test(item.path))
      throw new Error("Invalid bundled asset");
    const target = path.join(root, item.path);
    const stat = await fs.lstat(target);
    size += stat.size;
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      (await fs.realpath(target)) !== target ||
      stat.size > 2 * 1048576 ||
      size > 4 * 1048576
    )
      throw new Error("Invalid bundled asset");
    const bytes = await fs.readFile(target);
    if (createHash("sha256").update(bytes).digest("hex") !== item.sha256)
      throw new Error("Invalid bundled asset");
    assets.set(item.path === "index.html" ? "/" : `/${item.path}`, { bytes, type: item.type });
  }
  if (!assets.has("/")) throw new Error("Missing bundled assets");
  return assets;
}

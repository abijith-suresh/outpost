import { loadAssets } from "./assets.js";
import { childMain } from "./serve.js";

// Internal detached entry point. Only `outpost ui` launches it.
const code = await childMain(loadAssets).catch(() => 1);
process.exit(code);

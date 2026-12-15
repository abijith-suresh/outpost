import { loadAssets } from "./assets.js";
import { childMain } from "./serve.js";

// Internal detached entry point. Only `outpost ui` launches it.
// Cold-only commands (update, skill install/remove/status) refuse to run
// inside this warm child process. Any fresh cold CLI spawned from the
// manager must delete OUTPOST_WARM_RUNTIME from the child environment.
process.env.OUTPOST_WARM_RUNTIME = "1";
const code = await childMain(loadAssets).catch(() => 1);
process.exit(code);

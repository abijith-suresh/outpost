import { newControlKey } from "./control.js";
import { publishState, removeState, runtimeDirectory } from "./runtime.js";
import { type Asset, createManager } from "./server.js";

/** Stop after this long without a user action. Polling and reads never extend it. */
export const IDLE_MS = 30 * 60_000;
export const INSTANCE_ARGUMENT = "--outpost-ui-instance=";
export const PORT_ARGUMENT = "--outpost-ui-port=";
/** Child exit codes the launcher reports. */
export const EXIT = { failed: 1, portUnavailable: 2, alreadyPublished: 3 } as const;

/**
 * The detached manager process. Its stdio is ignored by the launcher, so it never writes
 * diagnostics that could carry paths, links or keys; it reports only through its exit code.
 */
export async function childMain(loadAssets: () => Promise<ReadonlyMap<string, Asset>>) {
  const [instanceFlag, portFlag] = process.argv.slice(2);
  const instance = instanceFlag?.startsWith(INSTANCE_ARGUMENT)
    ? instanceFlag.slice(INSTANCE_ARGUMENT.length)
    : "";
  const port = portFlag?.startsWith(PORT_ARGUMENT)
    ? Number(portFlag.slice(PORT_ARGUMENT.length))
    : Number.NaN;
  const home = process.env.OUTPOST_HOME;
  if (
    !/^[0-9a-f-]{36}$/.test(instance) ||
    !Number.isSafeInteger(port) ||
    port < 0 ||
    port > 65535 ||
    !home
  )
    return EXIT.failed;
  const selected = await runtimeDirectory(home, false);
  if (!selected) return EXIT.failed;
  const { runtime } = selected;
  const control = newControlKey();
  let manager: Awaited<ReturnType<typeof createManager>>;
  try {
    manager = await createManager(
      { home: selected.home, cwd: selected.home, environment: Object.freeze({ ...process.env }) },
      await loadAssets(),
      port,
      { control, idleMs: IDLE_MS, beforeClose: () => removeState(runtime, instance) }
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EADDRINUSE" || code === "EACCES" ? EXIT.portUnavailable : EXIT.failed;
  }
  const closed = new Promise<void>((resolve) => manager.server.once("close", resolve));
  const stop = () => void manager.stop().catch(() => {});
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stop);
  let published = false;
  try {
    published = await publishState(runtime, {
      format: 1,
      instance,
      pid: process.pid,
      port: manager.port,
      secret: control.secret,
      startedAt: new Date().toISOString(),
    });
  } catch {}
  if (!published) {
    await manager.stop().catch(() => {});
    return EXIT.alreadyPublished;
  }
  await closed;
  return 0;
}

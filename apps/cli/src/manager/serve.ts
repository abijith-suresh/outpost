import { newControlKey } from "./control.js";
import { publishState, recordExit, removeState, runtimeDirectory } from "./runtime.js";
import { type Asset, createManager } from "./server.js";

/** Stop after this long without a user action. Polling and reads never extend it. */
export const IDLE_MS = 30 * 60_000;
export const INSTANCE_ARGUMENT = "--outpost-ui-instance=";
export const PORT_ARGUMENT = "--outpost-ui-port=";
/** Child exit codes. Each names a startup stage, so failures are diagnosable without output. */
export const EXIT = {
  failed: 1,
  portUnavailable: 2,
  alreadyPublished: 3,
  runtime: 4,
  assets: 5,
  listen: 6,
  publish: 7,
} as const;

/**
 * The detached manager process. Its stdio is ignored by the launcher, so it never writes
 * diagnostics that could carry paths, links or keys; it reports only through its exit code.
 */
export async function childMain(loadAssets: () => Promise<ReadonlyMap<string, Asset>>) {
  const outcome = await serve(loadAssets);
  if (outcome.code !== 0 && outcome.runtime && outcome.instance)
    await recordExit(outcome.runtime, outcome.instance, outcome.code);
  return outcome.code;
}

async function serve(
  loadAssets: () => Promise<ReadonlyMap<string, Asset>>
): Promise<{ code: number; runtime?: string; instance?: string }> {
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
    return { code: EXIT.failed };
  const selected = await runtimeDirectory(home, false).catch(() => undefined);
  if (!selected) return { code: EXIT.runtime };
  const { runtime } = selected;
  const fail = (code: number) => ({ code, runtime, instance });
  const assets = await loadAssets().catch(() => undefined);
  if (!assets) return fail(EXIT.assets);
  const control = newControlKey();
  let manager: Awaited<ReturnType<typeof createManager>>;
  try {
    manager = await createManager(
      { home: selected.home, cwd: selected.home, environment: Object.freeze({ ...process.env }) },
      assets,
      port,
      { control, idleMs: IDLE_MS, beforeClose: () => removeState(runtime, instance) }
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return fail(code === "EADDRINUSE" || code === "EACCES" ? EXIT.portUnavailable : EXIT.listen);
  }
  const closed = new Promise<void>((resolve) => manager.server.once("close", resolve));
  const stop = () => void manager.stop().catch(() => {});
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stop);
  let published: boolean | undefined;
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
    return fail(published === false ? EXIT.alreadyPublished : EXIT.publish);
  }
  await closed;
  return { code: 0 };
}

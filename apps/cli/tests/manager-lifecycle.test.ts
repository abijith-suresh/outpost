import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { createServer as createHttpServer, type IncomingHttpHeaders } from "node:http";
import { createRequire } from "node:module";
import { connect, createServer as createNetServer, type Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import {
  CONTROL_TIMESTAMP_WINDOW_MS,
  controlRequestProof,
  newControlKey,
  sendControl,
  verifyControl,
} from "../src/manager/control.ts";
import {
  readState,
  recordExit,
  statePath,
  takeExit,
  UiError,
  type UiState,
} from "../src/manager/runtime.ts";
import { createManager } from "../src/manager/server.ts";
import {
  ensureManager,
  quoteWindowsArgument,
  requestLink,
  stopManager,
} from "../src/manager/ui.ts";
import {
  createTempDir,
  existsSync,
  os,
  path,
  readFileSync,
  setupAfterEach,
  writeFileSync,
} from "./helpers.ts";

setupAfterEach();
const require = createRequire(import.meta.url);
const cliRoot = fileURLToPath(new URL("..", import.meta.url));
const homes = new Set<string>();
const pids = new Set<number>();
// Outlives the per-test temporary directories that setupAfterEach removes.
const fixtures = mkdtempSync(path.join(os.tmpdir(), "outpost-ui-child-"));
const child = path.join(fixtures, "child.mjs");
afterAll(() => rmSync(fixtures, { recursive: true, force: true }));

// The detached child is the compiled runtime with stub assets; the packed smoke covers real ones.
beforeAll(() => {
  execFileSync(
    process.execPath,
    [
      path.join(path.dirname(require.resolve("typescript/package.json")), "bin", "tsc"),
      "-p",
      path.join(cliRoot, "tsconfig.json"),
    ],
    { cwd: cliRoot, stdio: "pipe" }
  );
  const serve = pathToFileURL(path.join(cliRoot, "dist", "manager", "serve.js")).href;
  writeFileSync(
    child,
    `import { childMain } from ${JSON.stringify(serve)};
const page = { bytes: Buffer.from("<!doctype html><title>Outpost</title>"), type: "text/html" };
process.exit(await childMain(async () => new Map([["/", page]])).catch(() => 1));
`
  );
}, 120_000);

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
afterEach(async () => {
  for (const home of homes) await stopManager(home).catch(() => {});
  // The child's cwd is its home; wait for exit so temporary homes can be removed.
  for (const pid of pids) {
    for (let i = 0; i < 100 && alive(pid); i++) await delay(50);
    if (alive(pid)) process.kill(pid);
  }
  homes.clear();
  pids.clear();
});

function home() {
  const selected = path.join(createTempDir("outpost-ui-"), "home");
  homes.add(selected);
  return selected;
}
async function start(selected: string, port = 0) {
  const state = await ensureManager(selected, port, child);
  pids.add(state.pid);
  return state;
}
const runtime = (selected: string) => path.join(selected, ".ui");
async function pair(state: UiState, link: string) {
  const origin = `http://127.0.0.1:${state.port}`;
  return fetch(`${origin}/api/v1/pair`, {
    method: "POST",
    headers: { "X-Outpost-Manager": "1", Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ proof: new URL(link).hash.slice(6) }),
  });
}
async function freePort() {
  const server = createNetServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
function deadPid() {
  return spawnSync(process.execPath, ["-e", ""]).pid as number;
}

it("starts one detached manager, reconnects with fresh one-time links and stops it", async () => {
  const selected = home();
  const started = Date.now();
  const first = await start(selected);
  expect(Date.now() - started).toBeLessThan(15_000);
  expect(alive(first.pid)).toBe(true);
  if (process.platform !== "win32")
    expect(statSync(statePath(runtime(selected))).mode & 0o077).toBe(0);
  const again = await start(selected);
  expect(again.instance).toBe(first.instance);

  const old = await requestLink(first);
  const fresh = await requestLink(again);
  expect(fresh).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${first.port}/#pair=[0-9a-f]{64}$`));
  expect(fresh).not.toBe(old);
  // Each request rotates the proof; a link pairs once.
  expect((await pair(first, old)).status).toBe(401);
  expect((await pair(first, fresh)).status).toBe(200);
  expect((await pair(first, fresh)).status).toBe(401);

  expect(await stopManager(selected)).toBe("stopped");
  expect(existsSync(statePath(runtime(selected)))).toBe(false);
  expect(await sendControl(first.port, { secret: first.secret }, "ping")).toEqual({
    kind: "gone",
  });
  expect(await stopManager(selected)).toBe("not-running");
});

it("starts once under concurrent launches", async () => {
  const selected = home();
  const states = await Promise.all([start(selected), start(selected), start(selected)]);
  expect(new Set(states.map((state) => state.instance)).size).toBe(1);
});

it("keeps explicit ports safe", async () => {
  const selected = home();
  const port = await freePort();
  const state = await start(selected, port);
  expect(state.port).toBe(port);
  expect((await start(selected, port)).instance).toBe(state.instance);
  expect((await start(selected, 0)).instance).toBe(state.instance);
  await expect(ensureManager(selected, await freePort(), child)).rejects.toThrow(
    /already running on port/
  );

  const busy = createNetServer();
  await new Promise<void>((resolve) => busy.listen(0, "127.0.0.1", resolve));
  try {
    const taken = (busy.address() as { port: number }).port;
    await expect(ensureManager(home(), taken, child)).rejects.toThrow(
      new UiError(`Port ${taken} is unavailable on 127.0.0.1. Choose another --port.`)
    );
  } finally {
    busy.close();
  }
});

it("replaces state whose listener is gone and recovers interrupted launch locks", async () => {
  const selected = home();
  const first = await start(selected);
  await stopManager(selected);
  // A crashed manager leaves its state behind with nothing listening.
  writeFileSync(statePath(runtime(selected)), JSON.stringify({ ...first, pid: deadPid() }), {
    mode: 0o600,
  });
  // An interrupted start leaves a lock owned by an exited process.
  const lock = path.join(runtime(selected), "launch.lock");
  writeFileSync(lock, JSON.stringify({ pid: deadPid(), token: "x", startedAt: "" }));
  const replaced = await start(selected);
  expect(replaced.instance).not.toBe(first.instance);
  expect(existsSync(lock)).toBe(false);

  // A lock whose PID looks alive is only recovered after the launch age limit.
  writeFileSync(lock, JSON.stringify({ pid: process.pid, token: "y", startedAt: "" }));
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  expect((await start(selected)).instance).toBe(replaced.instance);
});

it("refuses unreadable state without touching it", async () => {
  const selected = home();
  await start(selected);
  await stopManager(selected);
  writeFileSync(statePath(runtime(selected)), '{"format":2}', { mode: 0o600 });
  await expect(ensureManager(selected, 0, child)).rejects.toThrow(/unreadable or from another/);
  await expect(stopManager(selected)).rejects.toThrow(/unreadable or from another/);
  expect(readFileSync(statePath(runtime(selected)), "utf8")).toBe('{"format":2}');
});

it("never sends the key to a different listener on a stale port or trusts its reply", async () => {
  const selected = home();
  const real = await start(selected);
  await stopManager(selected);
  const seen: IncomingHttpHeaders[] = [];
  const impostor = createHttpServer((request, response) => {
    seen.push(request.headers);
    response.writeHead(200, { "Content-Type": "application/json", "X-Outpost-Proof": "0" });
    response.end(JSON.stringify({ ok: true, data: { link: "http://attacker.invalid/" } }));
  });
  await new Promise<void>((resolve) => impostor.listen(0, "127.0.0.1", resolve));
  try {
    const port = (impostor.address() as { port: number }).port;
    const stale = { ...real, port };
    writeFileSync(statePath(runtime(selected)), JSON.stringify(stale), { mode: 0o600 });
    await expect(requestLink(stale)).rejects.toThrow(UiError);
    const replaced = await start(selected);
    expect(replaced.port).not.toBe(port);
    expect(seen.length).toBeGreaterThan(0);
    const wire = JSON.stringify(seen);
    expect(wire.includes(real.secret)).toBe(false);
  } finally {
    impostor.close();
  }
});

it("treats an overloaded manager as busy, never as stale", async () => {
  const selected = home();
  const state = await start(selected);
  // Sixteen pairing requests that never send their bodies fill the request limit.
  const held: Socket[] = [];
  const origin = `127.0.0.1:${state.port}`;
  for (let i = 0; i < 16; i++) {
    const socket = connect(state.port, "127.0.0.1");
    socket.on("error", () => {});
    socket.write(
      `POST /api/v1/pair HTTP/1.1\r\nHost: ${origin}\r\nOrigin: http://${origin}\r\nX-Outpost-Manager: 1\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n`
    );
    held.push(socket);
  }
  try {
    let reply = await sendControl(state.port, { secret: state.secret }, "ping");
    for (let i = 0; i < 40 && reply.kind !== "busy"; i++) {
      await delay(25);
      reply = await sendControl(state.port, { secret: state.secret }, "ping");
    }
    expect(reply.kind).toBe("busy");
    await expect(ensureManager(selected, 0, child)).rejects.toThrow(/is busy/);
    await expect(stopManager(selected)).rejects.toThrow(/is busy/);
    expect(await readState(runtime(selected))).toEqual(state);
    expect(alive(state.pid)).toBe(true);
  } finally {
    for (const socket of held) socket.destroy();
  }
  // Once the load clears, the same manager answers; no second one was started.
  let again: UiState | undefined;
  for (let i = 0; i < 40 && !again; i++)
    again = await start(selected).catch(() => delay(25).then(() => undefined));
  expect(again?.instance).toBe(state.instance);
});

it("rejects malformed or unsigned control replies without throwing", async () => {
  const replies: Array<[number, Record<string, string>]> = [
    [200, { "X-Outpost-Proof": "\u00e9".repeat(64) }],
    [200, { "X-Outpost-Proof": "zz" }],
    [200, {}],
    [503, {}],
  ];
  let next = 0;
  const impostor = createHttpServer((_request, response) => {
    const [status, headers] = replies[next++] as [number, Record<string, string>];
    response.writeHead(status, { "Content-Type": "application/json", ...headers });
    response.end('{"ok":true,"data":{}}');
  });
  await new Promise<void>((resolve) => impostor.listen(0, "127.0.0.1", resolve));
  try {
    const port = (impostor.address() as { port: number }).port;
    const kinds = [];
    for (let i = 0; i < replies.length; i++)
      kinds.push((await sendControl(port, newControlKey(), "ping")).kind);
    expect(kinds).toEqual(["foreign", "foreign", "foreign", "busy"]);
  } finally {
    impostor.close();
  }
});

it("accepts control only with a fresh proof and never from a browser context", async () => {
  const selected = createTempDir("outpost-ui-control-");
  const key = newControlKey();
  const manager = await createManager(
    { home: selected, cwd: selected, environment: { ...process.env } },
    new Map(),
    0,
    { control: key }
  );
  try {
    expect((await sendControl(manager.port, key, "ping")).kind).toBe("ok");
    // An unsigned refusal is never treated as proof that the listener is stale.
    expect((await sendControl(manager.port, newControlKey(), "ping")).kind).toBe("busy");
    const ping = (headers: Record<string, string>) =>
      fetch(`${manager.origin}/control/v1/ping`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: "{}",
      });
    expect(
      (await ping({ "X-Outpost-Control": `${"a".repeat(64)}.${"b".repeat(64)}` })).status
    ).toBe(404);
    // Replays and browser-originated requests are refused even with a valid proof.
    let captured = "";
    const relay = createHttpServer((request, response) => {
      captured = String(request.headers["x-outpost-control"]);
      response.end();
    });
    await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
    await sendControl((relay.address() as { port: number }).port, key, "ping");
    relay.close();
    expect(captured).toMatch(/^[0-9a-f]{64}\.\d+\.[0-9a-f]{64}$/);
    expect(captured.includes(key.secret)).toBe(false);
    // The relay used the same path, so the proof would be valid if it were not single-use.
    expect((await ping({ "X-Outpost-Control": captured, Origin: manager.origin })).status).toBe(
      404
    );
    expect((await ping({ "X-Outpost-Control": captured })).status).toBe(200);
    expect((await ping({ "X-Outpost-Control": captured })).status).toBe(404);
  } finally {
    await manager.stop();
  }
});

it("binds control requests to the body and timestamp, expiring only old nonces", () => {
  const key = newControlKey();
  const body = Buffer.from("{}", "utf8");
  const now = Date.now();
  const seen = new Map<string, number>();
  const messageFor = (nonce: string, timestamp: number, proofBody: Buffer = body) =>
    ({
      method: "POST",
      headers: {
        "x-outpost-control": `${nonce}.${timestamp}.${controlRequestProof(
          key,
          "/control/v1/ping",
          nonce,
          timestamp,
          proofBody
        )}`,
      },
    }) as unknown as Parameters<typeof verifyControl>[0];

  // An edited body does not verify, and does not consume the nonce.
  const nonce = "a".repeat(64);
  expect(
    verifyControl(
      messageFor(nonce, now),
      key,
      "/control/v1/ping",
      seen,
      Buffer.from('{"x":1}'),
      now
    )
  ).toBeUndefined();
  expect(verifyControl(messageFor(nonce, now), key, "/control/v1/ping", seen, body, now)).toBe(
    nonce
  );
  // Replay of the consumed nonce is refused.
  expect(verifyControl(messageFor(nonce, now), key, "/control/v1/ping", seen, body, now)).toBe(
    undefined
  );
  // A correctly signed but stale request is refused by the timestamp window.
  const staleNonce = "b".repeat(64);
  const staleTs = now - CONTROL_TIMESTAMP_WINDOW_MS - 1;
  expect(
    verifyControl(messageFor(staleNonce, staleTs), key, "/control/v1/ping", seen, body, now)
  ).toBeUndefined();

  // Filling the cache past the old 4096 wholesale-clear threshold evicts only
  // expired nonces: fresh entries (and replay protection) survive.
  const expiredNonce = "c".repeat(64);
  seen.set(expiredNonce, now - CONTROL_TIMESTAMP_WINDOW_MS - 1);
  for (let i = 0; i < 5000; i++) seen.set(i.toString(16).padStart(64, "0"), now);
  const freshNonce = "d".repeat(64);
  expect(verifyControl(messageFor(freshNonce, now), key, "/control/v1/ping", seen, body, now)).toBe(
    freshNonce
  );
  expect(seen.has(expiredNonce)).toBe(false);
  expect(seen.has("0".repeat(64))).toBe(true);
  expect(seen.size).toBeGreaterThan(4096);
  expect(
    verifyControl(messageFor(freshNonce, now), key, "/control/v1/ping", seen, body, now)
  ).toBeUndefined();
});

it("stops after idling, but not while an action is active", async () => {
  const selected = createTempDir("outpost-ui-idle-");
  const manager = await createManager(
    { home: selected, cwd: selected, environment: { ...process.env } },
    new Map(),
    0,
    { idleMs: 200 }
  );
  const closed = new Promise((resolve) => manager.server.once("close", resolve));
  let busy = true;
  Object.defineProperty(manager.operations, "busy", { get: () => busy });
  // Reads do not count as activity, so polling cannot keep it alive.
  for (let i = 0; i < 8; i++) {
    await fetch(manager.origin);
    await delay(100);
  }
  expect(manager.server.listening).toBe(true);
  busy = false;
  await closed;
  expect(manager.server.listening).toBe(false);
});

it("quotes Windows launch arguments the way the C runtime parses them", () => {
  expect(quoteWindowsArgument("--outpost-ui-port=0")).toBe("--outpost-ui-port=0");
  expect(quoteWindowsArgument("C:\\Program Files\\outpost Ω\\child.js")).toBe(
    '"C:\\Program Files\\outpost Ω\\child.js"'
  );
  expect(quoteWindowsArgument("C:\\dir with space\\")).toBe('"C:\\dir with space\\\\"');
  expect(quoteWindowsArgument('a "b"')).toBe('"a \\"b\\""');
  expect(quoteWindowsArgument("")).toBe('""');
});

it("hands a failed start's exit code to the launcher once", async () => {
  const selected = createTempDir("outpost-ui-exit-");
  const instance = "11111111-1111-1111-1111-111111111111";
  expect(await takeExit(selected, instance)).toBeUndefined();
  await recordExit(selected, instance, 2);
  expect(await takeExit(selected, instance)).toBe(2);
  expect(await takeExit(selected, instance)).toBeUndefined();
});

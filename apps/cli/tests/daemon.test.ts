import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, cpSync, rmSync, statSync, symlinkSync } from "node:fs";
import { createServer, request } from "node:http";
import { type AddressInfo, createServer as listen, type Socket } from "node:net";
import { expect, it, vi } from "vitest";
import {
  createRemote,
  createTempDir,
  entry,
  existsSync,
  fail,
  ok,
  os,
  path,
  pauseCheckout,
  readFileSync,
  readJson,
  start,
  useHome,
  version,
  writeFileSync,
} from "./helpers.ts";

const record = () => path.join(process.env.OUTPOST_HOME as string, ".daemon", "daemon.json");
const daemon = () => readJson(record());
const origin = () => `http://127.0.0.1:${daemon().port}`;
const wait = (check: () => void | Promise<void>) =>
  vi.waitFor(check, { interval: 20, timeout: 15000 });

function otherBuild() {
  const root = createTempDir("outpost build ");
  cpSync(path.dirname(entry), root, { recursive: true });
  appendFileSync(path.join(root, "daemon.js"), "\n");
  return path.join(root, "cli.js");
}

it("answers discovery and rejects bad argv without starting a daemon", async () => {
  const home = useHome();
  expect((await start(["--version"]).result).stdout.trim()).toBe(version);
  const detail = await start(["help", "create"]).result;
  expect(detail.stdout).toContain("Usage: outpost create <ticket>");
  expect(await start(["create", "ticket", "--help"]).result).toEqual(detail);
  expect((await ok("describe", "repo", "add")).options.tag.repeatable).toBe(true);
  expect(await ok("daemon", "status")).toEqual({ status: "stopped" });
  for (const args of [
    ["create", "x"],
    ["create", "x", "--repo", "a", "--offline", "--offline"],
    ["remove", "x", "--discard-branch", "a=abc"],
    ["repo", "add", "url", "--base"],
    ["list", "--bad"],
    ["update"],
  ]) {
    const error = await fail(...args);
    expect(Object.keys(error).sort()).toEqual(["action", "message", "reason", "retryable"]);
    expect(error.reason).toBe("invalid-arguments");
  }
  expect(existsSync(home)).toBe(false);
});

it("reports a failed start without logging the request or environment", async () => {
  useHome();
  const binary = otherBuild();
  rmSync(path.join(path.dirname(binary), "ui"), { recursive: true });
  process.env.TEST_PRIVATE = "private-value";
  const result = await start(["status", "private-ticket", "--json"], { binary }).result;
  const log = readFileSync(path.join(path.dirname(record()), "daemon.log"), "utf8");
  expect(log).toContain("Could not load bundled UI");
  expect(log).not.toContain("private-");
  expect(JSON.parse(result.stderr).error).toMatchObject({
    reason: "daemon-unavailable",
    message: log.trim(),
  });
});

it("reports the first new startup message even when a stack follows", async () => {
  useHome();
  await ok("list");
  await ok("daemon", "stop");
  const log = path.join(path.dirname(record()), "daemon.log");
  writeFileSync(log, "prior failure\n    at prior frame\n", { mode: 0o600 });
  const binary = otherBuild();
  appendFileSync(
    path.join(path.dirname(binary), "daemon.js"),
    'process.nextTick(() => { throw new Error("private-value") });\n'
  );
  const result = await start(["list", "--json"], { binary }).result;
  const lines = readFileSync(log, "utf8").split("\n");
  expect(lines[2]).toContain("Uncaught exception.");
  expect(lines[3]).toMatch(/^ +at /);
  expect(lines.join("")).not.toContain("private-value");
  expect(JSON.parse(result.stderr).error.message).toBe(lines[2]);
});

it.skipIf(!process.allowedNodeEnvironmentFlags.has("--allow-net"))(
  "asks for loopback permission when the daemon cannot listen or the client cannot connect",
  async () => {
    useHome();
    await ok("list");
    const { instance } = daemon();
    process.env.NODE_OPTIONS =
      "--permission --allow-fs-read=* --allow-fs-write=* --allow-child-process --no-warnings";
    const connection = await fail("list");
    expect(connection.reason).toBe("daemon-unavailable");
    expect(connection.message).toContain("connect to 127.0.0.1 (ERR_ACCESS_DENIED)");
    expect(daemon().instance).toBe(instance);

    useHome();
    const denied = await fail("list");
    expect(denied.reason).toBe("daemon-unavailable");
    expect(denied.message).toContain("listen on 127.0.0.1 (ERR_ACCESS_DENIED)");
    expect(denied.action).toContain("Ask for permission");
    expect(denied.action).toContain("loopback");
    expect(connection.action).toBe(denied.action);
  }
);

it("serves simultaneous first commands and upgrades from one surviving daemon", async () => {
  useHome();
  for (const binary of [otherBuild(), otherBuild()]) {
    const results = await Promise.all(
      Array.from({ length: 12 }, () => start(["list", "--json"], { binary }).result)
    );
    for (const result of results) {
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        ok: true,
        command: "list",
        data: { workspaces: [] },
      });
    }
    expect((await ok("daemon", "status")).port).toBe(daemon().port);
    if (process.platform !== "win32") {
      expect(statSync(record()).mode & 0o777).toBe(0o600);
      expect(statSync(path.dirname(record())).mode & 0o777).toBe(0o700);
      await wait(() => {
        const processes = execFileSync("ps", ["-eo", "args="], { encoding: "utf8" }).split("\n");
        expect(processes.filter((line) => line.endsWith(`${binary} daemon run`))).toHaveLength(1);
      });
    }
  }
});

it("replaces a stale record without trusting its pid or disclosing credentials to a foreign listener", async () => {
  useHome();
  await ok("list");
  const stale = daemon();
  await ok("daemon", "stop");
  const observed: string[] = [];
  const server = createServer((req, res) => {
    observed.push(JSON.stringify([req.method, req.url, req.headers]));
    req.on("data", (chunk) => observed.push(String(chunk)));
    res.end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    process.env.TEST_PRIVATE = "never-send-me";
    writeFileSync(
      record(),
      JSON.stringify({ ...stale, pid: process.pid, port: (server.address() as AddressInfo).port }),
      { mode: 0o600 }
    );
    await ok("list");
    expect(daemon().instance).not.toBe(stale.instance);
    expect(observed.length).toBeGreaterThan(0);
    for (const message of observed) {
      expect(message).toContain("/api/v1/hello?nonce=");
      expect(message).not.toContain(stale.token);
      expect(message).not.toMatch(/authorization|never-send-me/i);
    }
  } finally {
    server.close();
  }
});

it("recovers from a reused port unless a live process could still be serving it", async () => {
  useHome();
  const first = start(["daemon", "run"]);
  await wait(() => expect(existsSync(record())).toBe(true));
  const stale = daemon();
  first.child.kill("SIGKILL");
  await first.result;
  const sockets = new Set<Socket>();
  const foreign = listen((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.resume();
  });
  foreign.listen(stale.port, "127.0.0.1");
  await once(foreign, "listening");
  try {
    await ok("list");
    expect(daemon().instance).not.toBe(stale.instance);
    await ok("daemon", "stop");
    writeFileSync(record(), JSON.stringify({ ...stale, pid: process.pid }), { mode: 0o600 });
    const contender = await start(["daemon", "run"]).result;
    expect(contender.code).toBe(1);
    expect(daemon().instance).toBe(stale.instance);
    const retry = start(["list", "--json"]);
    await wait(() => expect(sockets.size).toBe(1));
    for (const socket of sockets) socket.destroy();
    foreign.on("connection", (socket) => socket.end("Welcome!\r\n"));
    expect((await retry.result).code).toBe(0);
    expect(daemon().instance).not.toBe(stale.instance);
  } finally {
    for (const socket of sockets) socket.destroy();
    foreign.close();
  }
});

it("takes over from a daemon that closes while being asked whether it is running", async () => {
  useHome();
  await ok("list");
  const stale = daemon();
  await ok("daemon", "stop");
  const closing = listen((socket) => {
    closing.close();
    socket.once("data", () => socket.resetAndDestroy());
  });
  closing.listen(0, "127.0.0.1");
  await once(closing, "listening");
  const { port } = closing.address() as AddressInfo;
  writeFileSync(record(), JSON.stringify({ ...stale, pid: process.pid, port }), { mode: 0o600 });
  start(["daemon", "run"]);
  await wait(() => expect(daemon().instance).not.toBe(stale.instance));
});

it("recovers after a crash and exits when its record disappears", async () => {
  useHome();
  const first = start(["daemon", "run", "--port", "0"]);
  await wait(() => expect(existsSync(record())).toBe(true));
  const stale = daemon();
  first.child.kill("SIGKILL");
  await first.result;
  const next = start(["daemon", "run"]);
  await wait(() => expect(daemon().instance).not.toBe(stale.instance));
  rmSync(record());
  await ok("list");
  expect((await next.result).code).toBe(0);
  expect((await ok("daemon", "status")).status).toBe("running");
});

it("never sends a copied home's commands to the original home's daemon", async () => {
  const original = useHome();
  await ok("list");
  const copy = useHome();
  cpSync(original, copy, { recursive: true });
  const root = createTempDir("outpost-root-");
  await ok("config", "set", "worktrees-root", root);
  expect((await ok("config", "list")).worktreesRoot).toBe(root);
  expect(existsSync(path.join(original, "config.json"))).toBe(false);
});

it("treats a home reached through a link as the same home", async () => {
  const home = useHome();
  await ok("repo", "add", createRemote("svc").url);
  await ok("daemon", "stop");
  const link = path.join(createTempDir(), "link");
  symlinkSync(home, link, process.platform === "win32" ? "junction" : "dir");
  useHome(link);
  await ok("create", "T-1", "--repo", "svc");
  await ok("daemon", "stop");
  process.env.OUTPOST_HOME = home;
  expect((await ok("status", "T-1")).ready).toBe(true);
});

it("refuses work as soon as its record is replaced", async () => {
  useHome();
  await ok("list");
  const replaced = { ...daemon(), instance: "replacement" };
  writeFileSync(record(), JSON.stringify(replaced), { mode: 0o600 });
  expect((await post("list", { input: {} }, replaced.token)).status).toBe(409);
});

it("checks remotes after the daemon's first temporary directory is gone", async () => {
  useHome();
  const temporary = createTempDir("outpost-caller-");
  for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, temporary);
  await ok("list");
  vi.unstubAllEnvs();
  rmSync(temporary, { recursive: true });
  await ok("repo", "add", createRemote("svc").url, "--base", "main");
});

it("exits quietly when its reader closes the pipe", async () => {
  useHome();
  const { child, result } = start(["describe"]);
  child.stdout.destroy();
  expect(await result).toMatchObject({ code: 0, stderr: "" });
});

it("lets two agents create different tickets at once", async () => {
  useHome();
  await ok("repo", "add", createRemote("svc").url);
  await Promise.all(["T-1", "T-2"].map((ticket) => ok("create", ticket, "--repo", "svc")));
  for (const ticket of ["T-1", "T-2"]) expect((await ok("status", ticket)).ready).toBe(true);
});

it("exits after the last request goes idle", async () => {
  useHome();
  process.env.OUTPOST_DAEMON_IDLE_MS = "1500";
  const foreground = start(["daemon", "run"]);
  await wait(() => expect(existsSync(record())).toBe(true));
  await ok("list");
  expect((await foreground.result).code).toBe(0);
  expect(existsSync(record())).toBe(false);
});

it.each(["stop", "upgrade"])("drains active mutations during %s", async (action) => {
  useHome();
  await ok("repo", "add", createRemote("svc").url);
  const active = daemon();
  const gate = pauseCheckout("svc");
  const creating = ok("create", "ticket", "--repo", "svc");
  await gate.wait();
  const waiting =
    action === "stop"
      ? start(["daemon", "stop"])
      : start(["list", "--json"], { binary: otherBuild() });
  try {
    await wait(async () => expect((await ok("daemon", "status")).status).toBe("stopping"));
    expect(daemon().instance).toBe(active.instance);
    const refused = await post("list", { input: {} }, active.token);
    expect(refused.status).toBe(409);
  } finally {
    gate.release();
  }
  expect((await creating).ticket).toBe("ticket");
  const result = await waiting.result;
  expect(result.code, result.stderr).toBe(0);
  if (action === "stop") expect(existsSync(record())).toBe(false);
  else {
    expect(daemon().instance).not.toBe(active.instance);
    expect(JSON.parse(result.stdout).data.workspaces[0].ticket).toBe("ticket");
  }
});

it("reports interrupted without retry after losing an admitted operation", async () => {
  useHome();
  const foreground = start(["daemon", "run"]);
  await wait(() => expect(existsSync(record())).toBe(true));
  await ok("repo", "add", createRemote("svc").url);
  const gate = pauseCheckout("svc");
  const creating = fail("create", "once", "--repo", "svc");
  try {
    await gate.wait();
    foreground.child.kill("SIGKILL");
    await foreground.result;
    expect((await creating).reason).toBe("interrupted");
    expect((await ok("daemon", "status")).status).toBe("stopped");
  } finally {
    gate.release();
  }
});

async function post(
  operation: string,
  body: unknown,
  token?: string,
  headers: Record<string, string> = {}
) {
  const response = await fetch(`${origin()}/api/v1/${operation}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin(),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, reply: await response.json() };
}

it("distinguishes unknown operations, malformed requests and domain refusals", async () => {
  useHome();
  await ok("list");
  const { token } = daemon();
  expect((await post("unknown", { input: {} }, token)).status).toBe(404);
  const malformed = await post(
    "status",
    {
      input: { ticket: 42 },
      environment: { TOKEN: "private-value" },
    },
    token
  );
  expect(malformed.status).toBe(400);
  expect(malformed.reply.error.message).toMatch(/Expected string[\s\S]+ticket/);
  const badEnv = await post("list", { input: {}, environment: { KEY: ["private-value"] } }, token);
  expect(badEnv.status).toBe(400);
  expect(badEnv.reply.error.message).toContain("environment");
  for (const result of [malformed, badEnv])
    expect(JSON.stringify(result)).not.toContain("private-value");

  const flags = { ticket: "T", dryRun: false, offline: false };
  const create = await post("create", { input: { ...flags, repos: [], tags: [] } }, token);
  const remove = await post(
    "remove",
    {
      input: { ...flags, force: false, discard: { svc: "abc" } },
    },
    token
  );
  for (const result of [create, remove]) {
    expect(result.status).toBe(200);
    expect(result.reply.error.reason).toBe("invalid-arguments");
  }
  expect(create.reply.error.message).toContain("Select at least one");
  expect(remove.reply.error.message).toContain("full branch tip");
});

const link = async () =>
  new URL((await start(["ui", "--print"]).result).stdout.split("\n")[0]).hash.slice(6);

it("refuses a pairing link after its five-minute window", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("OUTPOST_VERSION", version);
  try {
    const { BrowserSession } = await import("../src/daemon/auth.ts");
    const sessions = new BrowserSession();
    const valid = sessions.issue();
    vi.advanceTimersByTime(5 * 60_000 - 1);
    expect(sessions.pair(valid)?.bearer).toMatch(/^[a-f0-9]{64}$/);
    const expired = sessions.issue();
    vi.advanceTimersByTime(5 * 60_000);
    expect(sessions.pair(expired)).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("pins browser requests to this origin and keeps every paired session until Outpost stops", async () => {
  useHome();
  const first = await link();
  const second = await link();
  const page = await fetch(origin());
  expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  expect(await page.text()).toContain("<title>Outpost</title>");
  for (const [name, value] of [
    ["Origin", "http://evil.example"],
    ["Sec-Fetch-Site", "cross-site"],
    ["Content-Type", "text/plain"],
  ])
    expect((await post("pair", { proof: first }, undefined, { [name]: value })).status).toBe(
      name === "Content-Type" ? 415 : 403
    );
  const badHost = request(origin(), { headers: { Host: "localhost" } });
  badHost.end();
  const [response] = await once(badHost, "response");
  expect(response.statusCode).toBe(403);
  response.resume();
  // Both links stay valid; each pairs once.
  const pair = await post("pair", { proof: first });
  expect(Object.keys(pair.reply.data)).toEqual(["bearer"]);
  const token = pair.reply.data.bearer;
  expect((await post("pair", { proof: first })).status).toBe(401);
  const other = (await post("pair", { proof: second })).reply.data.bearer;
  expect(other).not.toBe(token);
  expect((await post("pair", { proof: second })).status).toBe(401);
  expect((await post("pair", { proof: await link() })).status).toBe(200);
  for (const bearer of [token, other])
    expect((await post("list", { input: {} }, bearer)).reply).toEqual({
      ok: true,
      data: { workspaces: [] },
    });
  expect((await post("session", {}, token)).reply).toEqual({
    ok: true,
    data: { version, userHome: os.homedir() },
  });
  expect((await post("heartbeat", {}, other)).reply).toEqual({ ok: true, data: null });
  expect((await post("session", { extra: 1 }, token)).status).toBe(400);
  expect((await post("session", {}, daemon().token)).status).toBe(403);
  expect((await post("session", {}, "0".repeat(64))).status).toBe(401);
  expect((await post("list", { input: {}, environment: {} }, token)).status).toBe(403);
  expect((await post("daemon/link", {}, token)).status).toBe(403);
  expect((await post("daemon/stop", {}, token)).status).toBe(403);
  expect((await post("list", { input: { extra: true } }, token)).status).toBe(400);
  expect((await post("status", { input: { ticket: "A", extra: true } }, token)).status).toBe(400);
  expect((await post("list", { input: {}, extra: true }, token)).status).toBe(400);
  expect((await post("list", { input: "x".repeat(1024 * 1024) }, token)).status).toBe(413);
  const remote = createRemote("svc");
  const relative = await post("repo/branches", { input: { source: "." } }, token);
  expect(relative.reply.error).toMatchObject({
    reason: "invalid-arguments",
    message: "A clone path must be absolute.",
  });
  const branches = await post("repo/branches", { input: { source: remote.url } }, token);
  expect(branches.reply.data).toEqual({ branches: ["main"], head: "main", truncated: false });
  expect(existsSync(path.join(path.dirname(record()), "daemon.log"))).toBe(false);
  // Sessions end with the process.
  expect((await post("daemon/stop", {}, daemon().token)).reply).toEqual({ ok: true, data: null });
  await wait(() => expect(existsSync(record())).toBe(false));
  await ok("list");
  expect((await post("list", { input: {} }, token)).status).toBe(401);
});

it("lets the manager remove a workspace only as it was reviewed", async () => {
  const home = useHome();
  const remotes = { a: createRemote("a", { branches: ["develop"] }), b: createRemote("b") };
  for (const remote of Object.values(remotes)) await ok("repo", "add", remote.url);
  await ok("list");
  const bearer = (await post("pair", { proof: await link() })).reply.data.bearer;
  const call = async (operation: string, input: unknown) =>
    (await post(operation, { input }, bearer)).reply;
  const created = await call("create", {
    ticket: "T-1",
    repos: ["a", "b"],
    tags: [],
    dryRun: false,
    offline: false,
    bases: { a: "develop" },
  });
  expect(created.data.members.map((m: { base: string }) => m.base)).toEqual(["develop", "main"]);
  const worktree = path.join(created.data.path, "a");
  writeFileSync(path.join(worktree, ".gitignore"), "*.log\n");
  writeFileSync(path.join(worktree, "debug.log"), "x\n");
  writeFileSync(path.join(worktree, "README.md"), "edited\n");
  const flags = { ticket: "T-1", force: false, offline: false, discard: {} };
  const review = (await call("remove", { ...flags, dryRun: true })).data;
  expect(review.status).toBe("blocked");
  expect(review.blockers).toEqual([
    {
      member: "a",
      code: "dirty",
      message: "a has 1 modified file, 1 untracked file, 1 ignored file.",
      overridable: true,
      files: {
        modified: ["README.md"],
        untracked: [".gitignore"],
        modifiedCount: 1,
        untrackedCount: 1,
        ignoredCount: 1,
        submodules: false,
      },
    },
  ]);
  expect(review.members.map((m: { branch: { merged: boolean } }) => m.branch.merged)).toEqual([
    true,
    true,
  ]);
  // Without the reviewed fingerprint the manager may not remove anything.
  expect(
    (await post("remove", { input: { ...flags, force: true, dryRun: false } }, bearer)).status
  ).toBe(400);
  writeFileSync(path.join(worktree, "late.txt"), "made after the review\n");
  const changed = await call("remove", {
    ...flags,
    force: true,
    dryRun: false,
    expect: review.fingerprint,
  });
  expect(changed.error.reason).toBe("workspace-changed");
  expect(readFileSync(path.join(worktree, "late.txt"), "utf8")).toContain("after the review");
  const again = (await call("remove", { ...flags, force: true, dryRun: true })).data;
  expect(again.fingerprint).not.toBe(review.fingerprint);
  const removed = await call("remove", {
    ...flags,
    force: true,
    dryRun: false,
    expect: again.fingerprint,
  });
  expect(removed.data).toMatchObject({ status: "removed", manifest: "deleted" });
  expect(existsSync(path.join(home, "workspaces", "T-1.json"))).toBe(false);
});

it("counts a visible manager's heartbeat as activity", async () => {
  useHome();
  process.env.OUTPOST_DAEMON_IDLE_MS = "1500";
  const foreground = start(["daemon", "run"]);
  await wait(() => expect(existsSync(record())).toBe(true));
  const bearer = (await post("pair", { proof: await link() })).reply.data.bearer;
  for (let i = 0; i < 9; i++) {
    expect((await post("heartbeat", {}, bearer)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  expect(existsSync(record())).toBe(true);
  expect((await foreground.result).code).toBe(0);
  expect(existsSync(record())).toBe(false);
});

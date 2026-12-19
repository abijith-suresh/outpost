import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, cpSync, rmSync, statSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import {
  createRemote,
  createTempDir,
  entry,
  existsSync,
  fail,
  ok,
  path,
  pauseGit,
  readJson,
  setupAfterEach,
  start,
  useHome,
  version,
  writeFileSync,
} from "./helpers.ts";

setupAfterEach();

const record = () => path.join(process.env.OUTPOST_HOME as string, ".daemon", "daemon.json");
const daemon = () => readJson(record());
const origin = () => `http://127.0.0.1:${daemon().port}`;
const wait = (check: () => void | Promise<void>) =>
  vi.waitFor(check, { interval: 20, timeout: 5000 });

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

it("serves simultaneous first commands from one surviving daemon", async () => {
  useHome();
  const binary = otherBuild();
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
}, 30000);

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

it("lets two agents create different tickets at once", async () => {
  useHome();
  await ok("repo", "add", createRemote("svc").url);
  await Promise.all(["T-1", "T-2"].map((ticket) => ok("create", ticket, "--repo", "svc")));
  for (const ticket of ["T-1", "T-2"]) expect((await ok("status", ticket)).ready).toBe(true);
});

it("exits after the last request goes idle", async () => {
  useHome();
  process.env.OUTPOST_DAEMON_IDLE_MS = "250";
  const foreground = start(["daemon", "run"]);
  await wait(() => expect(existsSync(record())).toBe(true));
  await ok("list");
  expect((await foreground.result).code).toBe(0);
  expect(existsSync(record())).toBe(false);
});

it.skipIf(process.platform === "win32").each(["stop", "upgrade"])(
  "drains active mutations during %s",
  async (action) => {
    useHome();
    await ok("repo", "add", createRemote("svc").url);
    const active = daemon();
    const gate = pauseGit("svc");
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
  }
);

it.skipIf(process.platform === "win32")(
  "reports interrupted without retry after losing an admitted operation",
  async () => {
    useHome();
    const foreground = start(["daemon", "run"]);
    await wait(() => expect(existsSync(record())).toBe(true));
    await ok("repo", "add", createRemote("svc").url);
    const gate = pauseGit("svc");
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
  }
);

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

it("pins browser requests to this origin and pairs only one restricted session", async () => {
  useHome();
  const link = async () =>
    new URL((await start(["ui"]).result).stdout.split("\n")[0]).hash.slice(6);
  const proof = await link();
  const page = await fetch(origin());
  expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  expect(await page.text()).toContain("<title>Outpost</title>");
  for (const [name, value] of [
    ["Origin", "http://evil.example"],
    ["Sec-Fetch-Site", "cross-site"],
    ["Content-Type", "text/plain"],
  ])
    expect((await post("pair", { proof }, undefined, { [name]: value })).status).toBe(
      name === "Content-Type" ? 415 : 403
    );
  const badHost = request(origin(), { headers: { Host: "localhost" } });
  badHost.end();
  const [response] = await once(badHost, "response");
  expect(response.statusCode).toBe(403);
  response.resume();
  const pair = await post("pair", { proof });
  const token = pair.reply.data.bearer;
  expect(Date.parse(pair.reply.data.expiresAt)).toBeGreaterThan(Date.now());
  expect((await post("pair", { proof })).status).toBe(401);
  expect((await post("list", { input: {} }, token)).reply).toEqual({
    ok: true,
    data: { workspaces: [] },
  });
  expect((await post("list", { input: {}, environment: {} }, token)).status).toBe(403);
  expect((await post("remove", { input: {} }, token)).status).toBe(403);
  expect((await post("daemon/link", {}, token)).status).toBe(403);
  expect((await post("list", { input: { extra: true } }, token)).status).toBe(400);
  expect((await post("status", { input: { ticket: "A", extra: true } }, token)).status).toBe(400);
  expect((await post("list", { input: {}, extra: true }, token)).status).toBe(400);
  const remote = createRemote("svc");
  const branches = await post("repo/branches", { input: { source: remote.url } }, token);
  expect(branches.reply.data).toEqual({ branches: ["main"], head: "main", truncated: false });
  const next = await post("pair", { proof: await link() });
  expect((await post("list", { input: {} }, token)).status).toBe(401);
  expect((await post("daemon/stop", {}, next.reply.data.bearer)).reply).toEqual({
    ok: true,
    data: null,
  });
  await wait(() => expect(existsSync(record())).toBe(false));
});

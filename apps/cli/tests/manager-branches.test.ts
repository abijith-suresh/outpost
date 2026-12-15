import { randomUUID } from "node:crypto";
import { renameSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { createManager } from "../src/manager/server.ts";
import {
  createRemote,
  createTempDir,
  existsSync,
  git,
  path,
  preserved,
  readJson,
  setupAfterEach,
  snapshot,
  storeOf,
  useHome,
} from "./helpers.ts";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
setupAfterEach();

async function fixture() {
  const home = useHome();
  const manager = await createManager(
    { home, cwd: path.dirname(home), environment: { ...process.env } },
    new Map()
  );
  cleanups.push(() => manager.stop());
  const call = async (route: string, body?: unknown, bearer?: string) =>
    fetch(`${manager.origin}/api/v1/${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "X-Outpost-Manager": "1",
        Origin: manager.origin,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const proof = new URL(manager.pairingLink()).hash.slice(6);
  const bearer = (await (await call("pair", { proof })).json()).data.bearer as string;
  const view = async () =>
    (await (await call("snapshot?section=repositories", undefined, bearer)).json()).data;
  const branches = async (query: unknown) => {
    const response = await call("remote-branches", query, bearer);
    return { status: response.status, body: await response.json() };
  };
  const apply = async (operation: unknown) => {
    const requestId = randomUUID();
    const response = await call(
      "operations",
      { requestId, revision: (await view()).revision, operation },
      bearer
    );
    expect(response.status).toBe(202);
    return manager.operations.settled(requestId);
  };
  return { home, call, bearer, view, branches, apply };
}

it("lists a remote's live branches and HEAD on demand without registering or cloning", async () => {
  const { home, branches, call } = await fixture();
  const remote = createRemote("billing", { branches: ["develop"], head: "main" });
  remote.push("release.txt", "release\n", "release/2.0");
  const before = snapshot(remote.bare);
  expect((await call("remote-branches", { source: remote.url })).status).toBe(401);
  const listed = await branches({ source: ` ${remote.url} ` });
  expect(listed).toEqual({
    status: 200,
    body: {
      ok: true,
      data: { branches: ["develop", "main", "release/2.0"], head: "main", truncated: false },
    },
  });
  // A clone path lists its remote, not the clone's own branches.
  const clone = path.join(createTempDir(), "clone");
  git(path.dirname(clone), "clone", "--quiet", remote.bare, clone);
  git(clone, "branch", "local-only");
  expect((await branches({ source: clone })).body.data.branches).toEqual([
    "develop",
    "main",
    "release/2.0",
  ]);
  preserved(before);
  expect(existsSync(path.join(home, "repos.json"))).toBe(false);
  expect(existsSync(storeOf(home, "billing"))).toBe(false);
});

it("lists a registered repository by handle and reflects the remote as it is now", async () => {
  const { branches, view, apply } = await fixture();
  const remote = createRemote("api");
  await apply({ kind: "add-repository", source: remote.url, tags: [] });
  const handle = (await view()).repositories[0].handle as string;
  expect((await branches({ handle })).body.data.branches).toEqual(["main"]);
  remote.push("develop.txt", "develop\n", "develop");
  // Never cached: a refresh sees the branch pushed since the last listing.
  expect((await branches({ handle })).body.data.branches).toEqual(["develop", "main"]);
  expect((await branches({ handle: randomUUID() })).status).toBe(400);
});

it("separates unreachable remotes from invalid input with concise errors", async () => {
  const { branches } = await fixture();
  const remote = createRemote("gone");
  renameSync(remote.bare, `${remote.bare}.away`);
  const unreachable = await branches({ source: remote.url });
  expect(unreachable.status).toBe(502);
  expect(unreachable.body.error.code).toBe("remote-unreachable");
  expect(unreachable.body.error.message).toMatch(/^Could not reach the remote to list/);
  expect(unreachable.body.error.message.length).toBeLessThan(600);
  for (const query of [
    {},
    { source: "" },
    { source: remote.url, extra: true },
    { source: "https://user:secret@example.com/team/app.git" },
  ]) {
    const refused = await branches(query);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).not.toContain("secret");
  }
});

it("verifies a picked base when saving and keeps the saved state on refusal", async () => {
  const { home, apply, view } = await fixture();
  const remote = createRemote("web", { branches: ["develop"] });
  const added = await apply({
    kind: "add-repository",
    source: remote.url,
    base: "develop",
    tags: ["frontend"],
  });
  expect(added.state).toBe("succeeded");
  const handle = (await view()).repositories[0].handle as string;
  const registry = path.join(home, "repos.json");
  const saved = readJson(registry);

  const missing = await apply({
    kind: "set-repository",
    handle,
    base: "nope",
    clearBase: false,
    add: [],
    remove: [],
  });
  expect(missing).toMatchObject({ state: "failed", reason: "base-missing" });
  expect(missing.message).toContain("Branch nope does not exist on the remote of web");
  expect(readJson(registry)).toEqual(saved);

  renameSync(remote.bare, `${remote.bare}.away`);
  const unreachable = await apply({
    kind: "set-repository",
    handle,
    base: "main",
    clearBase: false,
    add: [],
    remove: [],
  });
  expect(unreachable).toMatchObject({ state: "failed", reason: "fetch-failed" });
  expect(readJson(registry)).toEqual(saved);
  // Tag edits and clearing the default never need the remote.
  const offline = await apply({
    kind: "set-repository",
    handle,
    clearBase: true,
    add: ["web"],
    remove: [],
  });
  expect(offline.state).toBe("succeeded");
  expect(readJson(registry).repositories[0]).not.toHaveProperty("baseBranch");
});

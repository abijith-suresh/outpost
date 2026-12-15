import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import { afterEach, expect, it, vi } from "vitest";
import * as processTools from "../src/child-process.ts";
import { createManager } from "../src/manager/server.ts";
import {
  createRemote,
  existsSync,
  git,
  mkdirSync,
  path,
  preserved,
  readFileSync,
  readJson,
  setupAfterEach,
  snapshot,
  useHome,
  writeFileSync,
} from "./helpers.ts";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
setupAfterEach();

async function fixture(prepare?: (home: string) => void) {
  const home = useHome();
  prepare?.(home);
  const manager = await createManager(
    { home, cwd: path.dirname(home), environment: { ...process.env } },
    new Map([
      ["/", { bytes: Buffer.from("<!doctype html><title>Outpost</title>"), type: "text/html" }],
    ])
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
  const view = async (section: "repositories" | "workspaces" = "repositories") =>
    (await (await call(`snapshot?section=${section}`, undefined, bearer)).json()).data;
  const submit = async (revision: string, operation: unknown, requestId = randomUUID()) => {
    const response = await call("operations", { requestId, revision, operation }, bearer);
    return { requestId, status: response.status, body: await response.json() };
  };
  /** Submits against the current revision and waits for the outcome. */
  const apply = async (operation: unknown) => {
    const sent = await submit((await view()).revision, operation);
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    return manager.operations.settled(sent.requestId);
  };
  return { home, manager, call, bearer, view, submit, apply };
}

it("authenticates metadata reads and never serves arbitrary paths or API HTML fallbacks", async () => {
  const { manager, call, bearer, view } = await fixture();
  expect((await call("snapshot?section=repositories")).status).toBe(401);
  const data = await view();
  expect(data.state).toBe("uninitialized");
  expect(data.revision).toMatch(/^[0-9a-f]{64}$/);
  expect(data).not.toHaveProperty("settings");
  expect((await fetch(`${manager.origin}/config.json`)).status).toBe(404);
  expect((await call(`workspaces/${randomUUID()}`, undefined, bearer)).status).toBe(404);
  expect((await call("unknown", undefined, bearer)).status).toBe(404);
  const page = await fetch(manager.origin);
  expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  expect(page.headers.get("x-frame-options")).toBe("DENY");
});

it("rejects unknown API versions before pairing or authenticated state reads", async () => {
  const { manager, bearer } = await fixture();
  for (const route of ["/api/v2/settings", "/api/v99/settings"]) {
    const response = await fetch(manager.origin + route, {
      headers: {
        Origin: manager.origin,
        "X-Outpost-Manager": "1",
        Authorization: `Bearer ${bearer}`,
      },
    });
    expect(response.status).toBe(404);
  }
  const response = await fetch(`${manager.origin}/api/v2/pair`, {
    method: "POST",
    headers: {
      Origin: manager.origin,
      "X-Outpost-Manager": "1",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ proof: new URL(manager.pairingLink()).hash.slice(6) }),
  });
  expect(response.status).toBe(404);
});

it("deduplicates an accepted mutation across sign-out and re-pairing without replay", async () => {
  const { home, manager, call, bearer, view } = await fixture();
  const body = {
    requestId: randomUUID(),
    revision: (await view()).revision,
    operation: { kind: "set-instructions", text: "one accepted write" },
  };
  const accepted = await (await call("operations", body, bearer)).json();
  expect(accepted.data.id).toBe(body.requestId);
  await manager.operations.settled(body.requestId);
  const config = path.join(home, "config.json");
  const before = readFileSync(config);
  expect(readJson(config).extraInstructions).toBe("one accepted write");
  await call("sign-out", {}, bearer);
  expect((await call("snapshot?section=repositories", undefined, bearer)).status).toBe(401);
  const proof = new URL(manager.pairingLink()).hash.slice(6);
  const second = (await (await call("pair", { proof })).json()).data.bearer;
  const duplicate = await (await call("operations", body, second)).json();
  expect(duplicate.data.state).toBe("succeeded");
  expect(readFileSync(config)).toEqual(before);
  const conflict = await call(
    "operations",
    { ...body, operation: { ...body.operation, text: "different" } },
    second
  );
  expect(conflict.status).toBe(409);
  expect((await conflict.json()).error.code).toBe("request-conflict");
  expect(readFileSync(config)).toEqual(before);
});

it("refuses oversized ordinary actions, wrong body classes and retired actions before a write", async () => {
  const { home, manager, bearer, view, submit } = await fixture();
  const post = (body: unknown, extra: Record<string, string> = {}) =>
    fetch(`${manager.origin}/api/v1/operations`, {
      method: "POST",
      headers: {
        Origin: manager.origin,
        "X-Outpost-Manager": "1",
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
        ...extra,
      },
      body: JSON.stringify(body),
    });
  expect((await post({ padding: "x".repeat(9000) })).status).toBe(413);
  expect(
    (await post({ operation: { kind: "add-repository" } }, { "X-Outpost-Body": "instructions" }))
      .status
  ).toBe(400);
  const { revision } = await view();
  for (const operation of [
    { kind: "register", checkoutPath: home, name: "x" },
    { kind: "restore", handle: randomUUID() },
    { kind: "remove-workspace", handle: randomUUID() },
    { kind: "add-repository", source: "file:///x.git", tags: [], unknown: true },
  ])
    expect((await submit(revision, operation)).status).toBe(400);
  expect(existsSync(home)).toBe(false);
});

it("returns 409 stale-state from the inside-lock check and keeps the newer state", async () => {
  const { home, manager, view, submit, apply } = await fixture();
  expect((await apply({ kind: "set-instructions", text: "first" })).state).toBe("succeeded");
  const config = path.join(home, "config.json");
  const random = await submit("0".repeat(64), { kind: "set-instructions", text: "random" });
  expect(random.status).toBe(409);
  expect(random.body.error.code).toBe("stale-state");
  const { revision } = await view();
  // A concurrent writer lands after the early check and before the lock is taken.
  const inventory = manager.operations.inventory;
  const original = inventory.read.bind(inventory);
  const spy = vi
    .spyOn(inventory, "read")
    .mockImplementationOnce(() =>
      original().pipe(
        Effect.tap(() =>
          Effect.sync(() =>
            writeFileSync(
              config,
              JSON.stringify({ ...readJson(config), extraInstructions: "newer CLI value" })
            )
          )
        )
      )
    );
  const newer = () => readFileSync(config);
  const sent = await submit(revision, { kind: "set-instructions", text: "stale browser value" });
  spy.mockRestore();
  expect(sent.status).toBe(409);
  expect(sent.body.error.code).toBe("stale-state");
  expect((await manager.operations.settled(sent.requestId)).state).toBe("failed");
  expect(readJson(config).extraInstructions).toBe("newer CLI value");
  expect(newer()).toEqual(readFileSync(config));
  expect(existsSync(path.join(home, ".mutation.lock"))).toBe(false);
});

it("refuses every action on old-release state and leaves its files byte-identical", async () => {
  let before: Record<string, string> = {};
  const { home, call, bearer, view, submit } = await fixture((home) => {
    mkdirSync(home, { recursive: true });
    writeFileSync(
      path.join(home, "config.json"),
      JSON.stringify({ version: 3, worktreesRoot: path.join(home, "worktrees") })
    );
    writeFileSync(path.join(home, "repos.json"), JSON.stringify({ version: 4, repos: [] }));
    before = snapshot(home);
  });
  const data = await view();
  expect(data.state).toBe("invalid");
  expect(data.notice).toContain("version 3");
  const settings = await call("settings", undefined, bearer);
  expect(settings.status).toBe(409);
  expect((await settings.json()).error.code).toBe("unsupported-state");
  const remote = createRemote("api");
  for (const operation of [
    { kind: "set-instructions", text: "never written" },
    { kind: "clear-instructions" },
    { kind: "set-future-root", absolutePath: path.join(home, "other") },
    { kind: "add-repository", source: remote.url, tags: [] },
  ]) {
    const sent = await submit(data.revision, operation);
    expect(sent.status).toBe(409);
    expect(sent.body.error.code).toBe("unsupported-state");
  }
  preserved(before);
  expect(Object.keys(snapshot(home)).sort()).toEqual(Object.keys(before).sort());
});

it("adds, edits and unregisters a repository through opaque handles", async () => {
  const { home, view, submit, apply } = await fixture();
  const remote = createRemote("api");
  const added = await apply({
    kind: "add-repository",
    source: remote.url,
    base: "main",
    tags: ["backend", "job"],
  });
  expect(added).toMatchObject({ state: "succeeded", message: "Registered api." });
  let data = await view();
  expect(data.state).toBe("ok");
  expect(data.repositories).toMatchObject([
    { id: "api", remoteUrl: remote.url, baseBranch: "main", tags: ["backend", "job"] },
  ]);
  const handle = data.repositories[0].handle;
  const registry = path.join(home, "repos.json");
  const bytes = readFileSync(registry);
  const duplicate = await apply({
    kind: "add-repository",
    source: remote.url,
    id: "other",
    tags: [],
  });
  expect(duplicate).toMatchObject({ state: "failed", reason: "repo-exists" });
  expect(readFileSync(registry)).toEqual(bytes);
  const invalid = await submit((await view()).revision, {
    kind: "add-repository",
    source: remote.url,
    id: "Not Portable",
    tags: [],
  });
  expect(invalid.status).toBe(400);
  expect(invalid.body.error.message).toContain("Invalid repository id");
  expect(readFileSync(registry)).toEqual(bytes);
  expect(
    await apply({ kind: "set-repository", handle, clearBase: true, add: ["web"], remove: ["job"] })
  ).toMatchObject({ state: "succeeded" });
  expect(readJson(registry).repositories[0]).not.toHaveProperty("baseBranch");
  expect(readJson(registry).repositories[0].tags).toEqual(["backend", "web"]);
  data = await view();
  expect(data.repositories[0]).toMatchObject({
    handle,
    baseBranch: null,
    tags: ["backend", "web"],
  });
  const unknown = await submit(data.revision, { kind: "unregister", handle: randomUUID() });
  expect(unknown.status).toBe(400);
  expect(await apply({ kind: "unregister", handle })).toMatchObject({ state: "succeeded" });
  expect(readJson(registry).repositories).toEqual([]);
});

it("creates and inspects a workspace from a real remote and refuses in-use unregistering", async () => {
  const { home, manager, view, submit, apply } = await fixture();
  const remote = createRemote("api");
  await apply({ kind: "add-repository", source: remote.url, tags: ["backend"] });
  const repos = await view();
  const handle = repos.repositories[0].handle;
  const operation = {
    kind: "create-workspace",
    ticket: "UI-1",
    selection: { handles: [handle], tags: [] },
    offline: false,
  };
  expect(
    (
      await submit(repos.revision, {
        ...operation,
        selection: { handles: [randomUUID()], tags: [] },
      })
    ).status
  ).toBe(400);
  expect(
    (
      await submit(repos.revision, {
        ...operation,
        selection: { handles: [handle, handle], tags: [] },
      })
    ).status
  ).toBe(400);
  const sent = await submit(repos.revision, operation);
  expect(sent.status).toBe(202);
  const created = await manager.operations.settled(sent.requestId);
  expect(created).toMatchObject({
    state: "succeeded",
    result: { kind: "workspace-created", ticket: "UI-1", branch: "feat/UI-1", memberCount: 1 },
  });
  expect((await submit(repos.revision, operation, sent.requestId)).body.data).toEqual(created);
  const worktree = path.join(home, "worktrees", "UI-1", "api");
  expect(git(worktree, "rev-parse", "HEAD")).toBe(git(remote.work, "rev-parse", "HEAD"));
  const workspaces = await view("workspaces");
  expect(workspaces.workspaces).toMatchObject([
    {
      ticket: "UI-1",
      state: "recorded",
      branch: "feat/UI-1",
      members: [{ id: "api", state: "active", base: "main" }],
    },
  ]);
  const inspect = { kind: "inspect-workspace", handle: workspaces.workspaces[0].handle };
  expect(await apply(inspect)).toMatchObject({
    state: "succeeded",
    result: {
      kind: "workspace-status",
      ticket: "UI-1",
      ready: true,
      members: [
        {
          id: "api",
          state: "active",
          worktree: "present",
          branch: "feat/UI-1",
          expectedBranch: "feat/UI-1",
          changes: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 },
          blockers: [],
        },
      ],
    },
  });
  writeFileSync(path.join(worktree, "notes.txt"), "work in progress\n");
  git(worktree, "checkout", "--quiet", "-b", "elsewhere");
  const dirty = await apply(inspect);
  expect(dirty.result).toMatchObject({
    ready: false,
    members: [
      {
        branch: "elsewhere",
        changes: { untracked: 1 },
        blockers: [{ code: "wrong-branch" }],
      },
    ],
  });
  const registry = readFileSync(path.join(home, "repos.json"));
  expect(await apply({ kind: "unregister", handle })).toMatchObject({
    state: "failed",
    reason: "repo-in-use",
  });
  expect(readFileSync(path.join(home, "repos.json"))).toEqual(registry);
  const tagged = await apply({
    kind: "create-workspace",
    ticket: "UI-2",
    selection: { handles: [], tags: ["backend"] },
    branch: "exact/ui-2",
    offline: true,
  });
  expect(tagged).toMatchObject({
    state: "succeeded",
    result: { ticket: "UI-2", branch: "exact/ui-2", memberCount: 1 },
  });
});

it("admits one action at a time and leaves a cancelled admitted create unproven", async () => {
  const { home, manager, call, bearer, view, submit, apply } = await fixture();
  await apply({ kind: "add-repository", source: createRemote("api").url, tags: [] });
  const repos = await view();
  const original = processTools.commandResult;
  let release!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const atCommand = new Promise<void>((resolve) => {
    reached = resolve;
  });
  // Hold only Git that runs while the home lock is held, after admission.
  const spy = vi.spyOn(processTools, "commandResult").mockImplementation((...args) =>
    existsSync(path.join(home, ".mutation.lock"))
      ? Effect.promise(() => {
          reached();
          return gate;
        }).pipe(Effect.andThen(original(...args)))
      : original(...args)
  );
  try {
    const sent = await submit(repos.revision, {
      kind: "create-workspace",
      ticket: "UI-CANCEL",
      selection: { handles: [repos.repositories[0].handle], tags: [] },
      offline: false,
    });
    expect(sent.status).toBe(202);
    await atCommand;
    const busy = await submit(repos.revision, { kind: "set-instructions", text: "later" });
    expect(busy.status).toBe(409);
    expect(busy.body.error.code).toBe("busy");
    const cancel = await call(`operations/${sent.requestId}/cancel`, {}, bearer);
    expect((await cancel.json()).data.state).toBe("draining");
    const outcome = await manager.operations.settled(sent.requestId);
    expect(outcome.state).toBe("unknown");
    expect(outcome.result).toBeUndefined();
    expect((await call(`operations/${sent.requestId}`, undefined, bearer)).status).toBe(200);
  } finally {
    release();
    spy.mockRestore();
  }
  expect(existsSync(path.join(home, ".mutation.lock"))).toBe(false);
  expect(existsSync(path.join(home, "workspaces", "UI-CANCEL.json"))).toBe(false);
  expect(existsSync(path.join(home, "config.json"))).toBe(false);
  expect((await apply({ kind: "set-instructions", text: "after cancel" })).state).toBe("succeeded");
});

it("stops gracefully: refuses new actions and lets the active one finish", async () => {
  const { home, manager, call, bearer, view, submit, apply } = await fixture();
  await apply({ kind: "add-repository", source: createRemote("api").url, tags: [] });
  const repos = await view();
  const original = processTools.commandResult;
  let release!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const atCommand = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const spy = vi.spyOn(processTools, "commandResult").mockImplementation((...args) =>
    existsSync(path.join(home, ".mutation.lock"))
      ? Effect.promise(() => {
          reached();
          return gate;
        }).pipe(Effect.andThen(original(...args)))
      : original(...args)
  );
  try {
    const sent = await submit(repos.revision, {
      kind: "create-workspace",
      ticket: "UI-STOP",
      selection: { handles: [repos.repositories[0].handle], tags: [] },
      offline: false,
    });
    expect(sent.status).toBe(202);
    await atCommand;
    expect((await call("stop", {}, bearer)).status).toBe(200);
    const refused = await submit(repos.revision, { kind: "set-instructions", text: "later" });
    expect(refused.status).toBe(503);
    // The open page can still follow the active action while the manager stops.
    const following = await call(`operations/${sent.requestId}`, undefined, bearer);
    expect((await following.json()).data.state).toBe("running");
    expect(manager.server.listening).toBe(true);
    release();
    expect((await manager.operations.settled(sent.requestId)).state).toBe("succeeded");
    await manager.stop();
    expect(manager.server.listening).toBe(false);
  } finally {
    release();
    spy.mockRestore();
  }
  expect(existsSync(path.join(home, "workspaces", "UI-STOP.json"))).toBe(true);
});

it("pages a section with cursors that a changed inventory invalidates", async () => {
  const repositories = Array.from({ length: 120 }, (_, index) => ({
    id: `repo-${String(index).padStart(3, "0")}`,
    remoteUrl: `https://example.com/repo-${index}.git`,
    tags: [],
    addedAt: "2026-01-01T00:00:00.000Z",
  }));
  const { home, call, bearer } = await fixture((home) => {
    mkdirSync(home, { recursive: true });
    writeFileSync(path.join(home, "repos.json"), JSON.stringify({ version: 5, repositories }));
  });
  const page = async (cursor?: string) => {
    const query = `snapshot?section=repositories${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const response = await call(query, undefined, bearer);
    return { status: response.status, body: await response.json() };
  };
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const { status, body } = await page(cursor);
    expect(status, JSON.stringify(body)).toBe(200);
    seen.push(...body.data.repositories.map((repo: { id: string }) => repo.id));
    cursor = body.data.nextCursor ?? undefined;
  } while (cursor);
  expect(seen).toEqual(repositories.map((repo) => repo.id));

  const second = (await page()).body.data.nextCursor as string;
  for (const forged of ["nope", "repositories:0:x", second.replace(/[0-9a-f]+$/, "0")])
    expect((await page(forged)).body.error.code).toBe("stale-state");
  expect(
    (
      await call(
        `snapshot?section=workspaces&cursor=${encodeURIComponent(second)}`,
        undefined,
        bearer
      )
    ).status
  ).toBe(409);
  writeFileSync(
    path.join(home, "repos.json"),
    JSON.stringify({ version: 5, repositories: repositories.slice(1) })
  );
  expect((await page(second)).status).toBe(409);
});

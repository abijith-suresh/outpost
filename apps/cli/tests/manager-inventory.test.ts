import { symlinkSync } from "node:fs";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import { ApplicationInvocation } from "../src/application/context.ts";
import { RecordedInventory } from "../src/application/inventory.ts";
import { setExtraInstructions } from "../src/application/settings.ts";
import {
  createRemote,
  createTempDir,
  existsSync,
  mkdirSync,
  ok,
  path,
  preserved,
  readFileSync,
  readJson,
  setupAfterEach,
  snapshot,
  useHome,
  writeFileSync,
} from "./helpers.ts";

setupAfterEach();

const run = <A, E>(effect: Effect.Effect<A, E, never>) => Effect.runPromise(effect);
const read = (inventory: RecordedInventory) =>
  run(inventory.read().pipe(Effect.provide(NodeServices.layer)));
const guarded = (home: string, inventory: RecordedInventory, revision: string, text: string) =>
  run(
    setExtraInstructions(text).pipe(
      Effect.provideService(ApplicationInvocation, {
        home,
        cwd: path.dirname(home),
        environment: { ...process.env },
        beforeMutation: inventory.checkRevision(revision),
      }),
      Effect.provide(NodeServices.layer)
    )
  );
const manifest = (ticket: string, root: string) => ({
  version: 9,
  ticket,
  branch: `feat/${ticket}`,
  root,
  createdAt: "2026-01-01T00:00:00.000Z",
  members: [
    {
      id: "api",
      remoteUrl: "file:///nowhere/api.git",
      base: "main",
      baseCommit: "a".repeat(40),
      state: "active",
    },
  ],
});

it("reads a missing home as uninitialized without creating it", async () => {
  const home = useHome();
  const view = await read(new RecordedInventory(home));
  expect(view).toMatchObject({ state: "uninitialized", repositories: [], workspaces: [] });
  expect(view.revision).toMatch(/^[0-9a-f]{64}$/);
  expect(existsSync(home)).toBe(false);
});

it("lists recorded repositories and manifests without changing any file", async () => {
  const home = useHome();
  const remote = createRemote("api");
  await ok("repo", "add", remote.url, "--tag", "backend");
  mkdirSync(path.join(home, "workspaces"));
  writeFileSync(
    path.join(home, "workspaces", "T-1.json"),
    JSON.stringify(manifest("T-1", path.join(home, "worktrees")))
  );
  writeFileSync(path.join(home, "workspaces", "OLD.json"), JSON.stringify({ version: 8 }));
  const before = snapshot(home);
  const inventory = new RecordedInventory(home);
  const first = await read(inventory);
  const second = await read(inventory);
  expect(second.revision).toBe(first.revision);
  expect(first.state).toBe("ok");
  expect(first.repositories).toMatchObject([
    {
      id: "api",
      remoteUrl: remote.url,
      baseBranch: null,
      tags: ["backend"],
      storeInitialized: false,
    },
  ]);
  expect(first.workspaces).toMatchObject([
    { ticket: "OLD", state: "invalid", message: expect.stringContaining("version 8") },
    {
      ticket: "T-1",
      state: "recorded",
      branch: "feat/T-1",
      path: path.join(home, "worktrees", "T-1"),
      members: [{ id: "api", state: "active", base: "main" }],
    },
  ]);
  const handle = first.repositories[0]?.handle ?? "";
  expect(handle).toMatch(/^[0-9a-f-]{36}$/);
  expect(inventory.resolve(handle, "repo")).toBe("api");
  expect(inventory.resolve(handle, "workspace")).toBeUndefined();
  preserved(before);
});

it("changes the revision for config, registry and manifest bytes but not for the lock", async () => {
  const home = useHome();
  const inventory = new RecordedInventory(home);
  const revisions = [(await read(inventory)).revision];
  await ok("repo", "add", createRemote("api").url);
  revisions.push((await read(inventory)).revision);
  await ok("config", "set", "worktreesRoot", createTempDir());
  revisions.push((await read(inventory)).revision);
  mkdirSync(path.join(home, "workspaces"));
  writeFileSync(path.join(home, "workspaces", "T-1.json"), JSON.stringify(manifest("T-1", home)));
  revisions.push((await read(inventory)).revision);
  expect(new Set(revisions).size).toBe(revisions.length);
  writeFileSync(path.join(home, ".mutation.lock"), "{}\n");
  expect((await read(inventory)).revision).toBe(revisions.at(-1));
});

it("refuses a stale revision inside the home lock and allows an unchanged one", async () => {
  const home = useHome();
  const inventory = new RecordedInventory(home);
  const initial = await read(inventory);
  await guarded(home, inventory, initial.revision, "browser text");
  expect(readJson(path.join(home, "config.json")).extraInstructions).toBe("browser text");
  const bytes = readFileSync(path.join(home, "config.json"));
  await expect(guarded(home, inventory, initial.revision, "stale text")).rejects.toThrow(
    "State changed"
  );
  expect(readFileSync(path.join(home, "config.json"))).toEqual(bytes);
  expect(existsSync(path.join(home, ".mutation.lock"))).toBe(false);
});

it("reports old-release state as invalid without decoding or touching it", async () => {
  const home = useHome();
  mkdirSync(home, { recursive: true });
  writeFileSync(
    path.join(home, "config.json"),
    JSON.stringify({ version: 3, worktreesRoot: path.join(home, "worktrees") })
  );
  const before = snapshot(home);
  const view = await read(new RecordedInventory(home));
  expect(view.state).toBe("invalid");
  expect(view.notice).toContain("version 3");
  expect(view.repositories).toEqual([]);
  expect(view.settings).toBeUndefined();
  preserved(before);
});

it.skipIf(process.platform === "win32")(
  "refuses redirected metadata instead of reading it",
  async () => {
    const home = useHome();
    mkdirSync(home, { recursive: true });
    const sentinel = path.join(createTempDir(), "sentinel.json");
    writeFileSync(sentinel, JSON.stringify({ version: 5, repositories: [] }));
    symlinkSync(sentinel, path.join(home, "repos.json"));
    await expect(read(new RecordedInventory(home))).rejects.toThrow("Recorded metadata");
  }
);

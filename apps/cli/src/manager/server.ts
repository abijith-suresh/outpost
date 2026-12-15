import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { ApplicationInvocation, type Invocation } from "../application/context.js";
import { RecordedInventory } from "../application/inventory.js";
import { type ControlKey, controlProof, verifyControl } from "./control.js";
import { ManagerOperations } from "./operations.js";
import { RemoteBranchListings } from "./remote-branches.js";
import {
  ManagerSession,
  RequestFailure,
  readJson,
  SECURITY_HEADERS,
  validateRequest,
} from "./security.js";
export type Asset = { bytes: Uint8Array; type: string };
export type ManagerOptions = {
  /** Enables the CLI control channel. Browsers never hold this key. */
  control?: ControlKey;
  /** Stop after this long without a user action. Reads and polling never extend it. */
  idleMs?: number;
  /** Runs after active work settles and before the listener closes. */
  beforeClose?: () => Promise<void>;
};
/** Internal build-owned assets only. This map is never populated from a browser request. */
export async function createManager(
  context: Invocation,
  assets: ReadonlyMap<string, Asset>,
  port = 0,
  options: ManagerOptions = {}
) {
  // Pin one spelling of the selected home. A missing home stays missing until a first write.
  const home = await realpath(context.home).catch(() => path.resolve(context.home));
  const inventory = new RecordedInventory(home);
  const pinned = { ...context, home, environment: Object.freeze({ ...context.environment }) };
  const operations = new ManagerOperations(inventory, pinned);
  const branchListings = new RemoteBranchListings(inventory, pinned);
  let origin = "";
  let session: ManagerSession;
  let draining = false;
  let requests = 0;
  const cursors = new Map<string, { section: string; offset: number; revision: string }>();
  const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.runPromise(
      effect.pipe(
        Effect.provideService(ApplicationInvocation, pinned),
        Effect.provide(NodeServices.layer)
      ) as Effect.Effect<A, E>
    );
  let lastAction = Date.now();
  const touch = () => {
    lastAction = Date.now();
  };
  let idleTimer: ReturnType<typeof setInterval> | undefined;
  let stopPromise: Promise<void> | undefined;
  /** Graceful: admits nothing new and lets the active action finish. It never cancels work. */
  const stop = () =>
    (stopPromise ??= (async () => {
      draining = true;
      clearInterval(idleTimer);
      await operations.drain();
      await options.beforeClose?.().catch(() => {});
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeIdleConnections();
      });
    })());
  const seenNonces = new Set<string>();
  const server: Server = createServer(
    {
      maxHeaderSize: 8192,
      headersTimeout: 5000,
      requestTimeout: 5000,
      connectionsCheckingInterval: 1000,
    },
    async (request, response) => {
      for (const [key, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(key, value);
      const json = (status: number, value: unknown) => {
        const bytes = Buffer.from(JSON.stringify(value));
        if (bytes.length > 524288)
          throw new RequestFailure(413, "inspection-limit", "Response exceeds inspection limits.");
        response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
        response.end(bytes);
      };
      try {
        if (++requests > 16) throw new RequestFailure(503, "busy", "Manager is busy.");
        const { url, api } = validateRequest(request, origin);
        if (url.pathname.startsWith("/control/")) {
          const key = options.control;
          const nonce = key ? verifyControl(request, key, url.pathname, seenNonces) : undefined;
          if (!key || !nonce || url.search)
            throw new RequestFailure(404, "not-found", "Unknown resource.");
          if (JSON.stringify(await readJson(request, 64)) !== "{}")
            throw new RequestFailure(400, "invalid-input", "Empty input required.");
          const reply = (data: unknown) => {
            const body = JSON.stringify({ ok: true, data });
            response.setHeader("X-Outpost-Proof", controlProof(key, nonce, body));
            response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
            response.end(body);
          };
          if (url.pathname === "/control/v1/ping")
            return reply({ stopping: draining, active: operations.busy });
          if (url.pathname === "/control/v1/stop") {
            reply({ stopping: true, active: operations.busy });
            void stop();
            return;
          }
          if (url.pathname === "/control/v1/link") {
            if (draining) return reply({ stopping: true, active: operations.busy });
            touch();
            return reply({ stopping: false, link: session.rotate() });
          }
          throw new RequestFailure(404, "not-found", "Unknown resource.");
        }
        // While stopping, an open page can still follow, or explicitly cancel, the active action.
        if (
          draining &&
          request.method !== "GET" &&
          !/^\/api\/v1\/operations\/[0-9a-f-]{36}\/cancel$/.test(url.pathname)
        )
          throw new RequestFailure(503, "busy", "Manager is stopping.");
        if (!api) {
          if (request.method !== "GET" || url.search)
            throw new RequestFailure(404, "not-found", "Unknown resource.");
          const asset = assets.get(url.pathname);
          if (!asset) throw new RequestFailure(404, "not-found", "Unknown resource.");
          response.writeHead(200, { "Content-Type": asset.type });
          response.end(asset.bytes);
          return;
        }
        const suffix = url.pathname.slice(8);
        if (suffix !== "snapshot" && url.search)
          throw new RequestFailure(400, "invalid-target", "Unsupported query.");
        if (suffix === "pair" && request.method === "POST") {
          const body = await readJson(request, 1024);
          if (
            typeof body !== "object" ||
            body === null ||
            Object.keys(body).join() !== "proof" ||
            !("proof" in body) ||
            typeof body.proof !== "string"
          )
            throw new RequestFailure(400, "invalid-input", "Invalid pairing proof.");
          json(200, { ok: true, data: session.pair(body.proof) });
          touch();
          return;
        }
        session.authenticate(request.headers.authorization);
        if (suffix === "snapshot" && request.method === "GET") {
          for (const key of url.searchParams.keys())
            if (!["section", "cursor"].includes(key) || url.searchParams.getAll(key).length !== 1)
              throw new RequestFailure(400, "invalid-target", "Invalid snapshot query.");
          const section = url.searchParams.get("section");
          if (section !== "repositories" && section !== "workspaces")
            throw new RequestFailure(400, "invalid-input", "Select a recorded inventory section.");
          const data = await run(inventory.read());
          let offset = 0;
          const cursor = url.searchParams.get("cursor");
          if (cursor) {
            const next = cursors.get(cursor);
            if (!next || next.section !== section || next.revision !== data.revision)
              throw new RequestFailure(409, "stale-state", "Reload changed inventory.");
            offset = next.offset;
          }
          const rows = section === "repositories" ? data.repositories : data.workspaces;
          let nextCursor: string | null = null;
          if ([...cursors.values()].some((cursor) => cursor.revision !== data.revision))
            cursors.clear();
          if (offset + 50 < rows.length) {
            const existing = [...cursors].find(
              ([, value]) =>
                value.section === section &&
                value.offset === offset + 50 &&
                value.revision === data.revision
            );
            if (existing) nextCursor = existing[0];
            else {
              if (cursors.size >= 8192)
                throw new RequestFailure(
                  409,
                  "inspection-limit",
                  "Restart this manager after inspecting current actions."
                );
              nextCursor = randomUUID();
              cursors.set(nextCursor, { section, offset: offset + 50, revision: data.revision });
            }
          }
          json(200, {
            ok: true,
            data: {
              revision: data.revision,
              observedAt: data.observedAt,
              state: data.state,
              repositories:
                section === "repositories" ? data.repositories.slice(offset, offset + 50) : [],
              workspaces:
                section === "workspaces" ? data.workspaces.slice(offset, offset + 50) : [],
              nextCursor,
              ...(data.notice ? { notice: data.notice } : {}),
            },
          });
          return;
        }
        if (suffix === "settings" && request.method === "GET") {
          const data = await run(inventory.read());
          if (data.state === "invalid" || !data.settings)
            throw new RequestFailure(
              409,
              "unsupported-state",
              data.notice ?? "Recorded state cannot be used by this release."
            );
          json(200, {
            ok: true,
            data: {
              revision: data.revision,
              worktreesRoot: data.settings.worktreesRoot,
              extraInstructions: data.settings.extraInstructions,
            },
          });
          return;
        }
        if (suffix === "remote-branches" && request.method === "POST") {
          const body = await readJson(request);
          // A closed page or a superseded request stops the Git child.
          const abort = new AbortController();
          const abandon = () => {
            if (!response.writableEnded) abort.abort();
          };
          response.once("close", abandon);
          try {
            json(200, { ok: true, data: await branchListings.list(body, abort.signal) });
          } finally {
            response.off("close", abandon);
          }
          return;
        }
        if (suffix === "operations" && request.method === "POST") {
          const extended = request.headers["x-outpost-body"];
          if (extended !== undefined && extended !== "instructions")
            throw new RequestFailure(400, "invalid-input", "Invalid request body class.");
          const body = await readJson(request, extended === "instructions" ? 98304 : 8192);
          if (
            extended === "instructions" &&
            (typeof body !== "object" ||
              body === null ||
              !("operation" in body) ||
              typeof body.operation !== "object" ||
              body.operation === null ||
              !("kind" in body.operation) ||
              body.operation.kind !== "set-instructions")
          )
            throw new RequestFailure(
              400,
              "invalid-input",
              "Instruction body class requires an instructions action."
            );
          touch();
          json(202, { ok: true, data: await operations.submit(body) });
          return;
        }
        const operation = /^operations\/([0-9a-f-]{36})(\/cancel)?$/.exec(suffix);
        if (
          operation &&
          ((!operation[2] && request.method === "GET") ||
            (operation[2] && request.method === "POST"))
        ) {
          if (operation[2]) {
            touch();
            const body = await readJson(request);
            if (JSON.stringify(body) !== "{}")
              throw new RequestFailure(400, "invalid-input", "Empty input required.");
          }
          json(200, {
            ok: true,
            data: operation[2] ? operations.cancel(operation[1]!) : operations.get(operation[1]!),
          });
          return;
        }
        if ((suffix === "sign-out" || suffix === "stop") && request.method === "POST") {
          const body = await readJson(request);
          if (JSON.stringify(body) !== "{}")
            throw new RequestFailure(400, "invalid-input", "Empty input required.");
          json(200, { ok: true, data: null });
          if (suffix === "sign-out") session.signOut();
          else void stop();
          return;
        }
        throw new RequestFailure(404, "not-found", "Unknown manager operation.");
      } catch (error) {
        if (!response.headersSent && !response.destroyed) {
          const failure =
            error instanceof RequestFailure
              ? error
              : new RequestFailure(
                  409,
                  "inspection-unavailable",
                  "Recorded state is unavailable or changed. Preserve files and inspect with the CLI."
                );
          json(failure.status, {
            ok: false,
            error: { code: failure.code, message: failure.message },
          });
        }
      } finally {
        requests--;
      }
    }
  );
  server.maxConnections = 32;
  server.keepAliveTimeout = 1000;
  server.on("upgrade", (_request, socket) => socket.destroy());
  server.on("connect", (_request, socket) => socket.destroy());
  server.on("clientError", (_error, socket) => {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing manager listener");
  origin = `http://127.0.0.1:${address.port}`;
  session = new ManagerSession(origin);
  const idleMs = options.idleMs;
  if (idleMs !== undefined) {
    idleTimer = setInterval(
      () => {
        // The idle clock starts when the last action settles, never during one.
        if (operations.busy) touch();
        else if (Date.now() - lastAction >= idleMs) void stop();
      },
      Math.max(25, Math.min(60000, idleMs / 4))
    );
    idleTimer.unref();
  }
  return {
    origin,
    port: address.port,
    pairingLink: () => session.rotate(),
    stop,
    server,
    operations,
  };
}

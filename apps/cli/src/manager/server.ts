import { Console as NodeConsole } from "node:console";
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { ApplicationInvocation, type Invocation } from "../application/context.js";
import { RecordedInventory } from "../application/inventory.js";
import { type CliBuildInfo, getCliBuildInfo } from "../build-info.js";
import { findCommandPrefix } from "../command-spec.js";
import { commandTokens } from "../early-output.js";
import { run as runCliProgram } from "../program.js";
import {
  type CliStreamRequest,
  type ControlKey,
  controlFrameProof,
  controlProof,
  verifyControl,
} from "./control.js";
import { ManagerOperations } from "./operations.js";
import { RemoteBranchListings } from "./remote-branches.js";
import { selectedHome, WARM_RUNTIME_ENV } from "./runtime.js";
import {
  ManagerSession,
  parseJsonBytes,
  RequestFailure,
  readBodyBytes,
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
  /** Override build identity (primarily for tests). */
  cliInfo?: CliBuildInfo;
};

const UUID_PATTERN = /^[0-9a-f-]{36}$/;

function parseCliControlRequest(raw: unknown): CliStreamRequest {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new RequestFailure(400, "invalid-input", "Invalid CLI request.");
  const value = raw as Record<string, unknown>;
  if (
    typeof value.version !== "string" ||
    typeof value.buildId !== "string" ||
    typeof value.requestId !== "string" ||
    !UUID_PATTERN.test(value.requestId) ||
    !Array.isArray(value.argv) ||
    value.argv.some((item) => typeof item !== "string") ||
    typeof value.cwd !== "string" ||
    typeof value.env !== "object" ||
    value.env === null ||
    Array.isArray(value.env)
  )
    throw new RequestFailure(400, "invalid-input", "Invalid CLI request.");
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(value.env as Record<string, unknown>)) {
    if (k === WARM_RUNTIME_ENV) continue;
    if (typeof v === "string") env[k] = v;
    else if (v !== undefined)
      throw new RequestFailure(400, "invalid-input", "Invalid CLI environment.");
  }
  const rawTty =
    typeof value.tty === "object" && value.tty !== null && !Array.isArray(value.tty)
      ? (value.tty as Record<string, unknown>)
      : {};
  return {
    version: value.version,
    buildId: value.buildId,
    requestId: value.requestId,
    argv: value.argv as string[],
    cwd: value.cwd,
    env,
    tty: {
      stdoutIsTTY: rawTty.stdoutIsTTY === true,
      stderrIsTTY: rawTty.stderrIsTTY === true,
      stdinIsTTY: rawTty.stdinIsTTY === true,
    },
  };
}

/** Internal build-owned assets only. This map is never populated from a browser request. */
export async function createManager(
  context: Invocation,
  assets: ReadonlyMap<string, Asset>,
  port = 0,
  options: ManagerOptions = {}
) {
  // Pin one spelling of the selected home. A missing home stays missing until a first write.
  const home = await realpath(context.home).catch(() => path.resolve(context.home));
  const cliInfo = options.cliInfo ?? getCliBuildInfo();
  const inventory = new RecordedInventory(home);
  const pinnedEnv = { ...context.environment };
  delete pinnedEnv[WARM_RUNTIME_ENV];
  const pinned = { ...context, home, environment: Object.freeze(pinnedEnv) };
  const operations = new ManagerOperations(inventory, pinned);
  const branchListings = new RemoteBranchListings(inventory, pinned);
  const activeCli = new Map<string, { abort: AbortController; done: Promise<void> }>();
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
      await Promise.all([...activeCli.values()].map((entry) => entry.done));
      await options.beforeClose?.().catch(() => {});
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeIdleConnections();
      });
    })());
  const seenNonces = new Map<string, number>();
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
          if (!key || url.search) throw new RequestFailure(404, "not-found", "Unknown resource.");
          // The MAC binds the exact body bytes, so read them (bounded per
          // route) before verifying, then parse the verified bytes below.
          const bodyLimit =
            url.pathname === "/control/v1/cli"
              ? 512 * 1024
              : url.pathname === "/control/v1/cli-cancel"
                ? 256
                : url.pathname.startsWith("/control/v1/")
                  ? 64
                  : 8192;
          const rawBody = await readBodyBytes(request, bodyLimit);
          const nonce = verifyControl(request, key, url.pathname, seenNonces, rawBody);
          if (!nonce) throw new RequestFailure(404, "not-found", "Unknown resource.");
          const reply = (data: unknown) => {
            const body = JSON.stringify({ ok: true, data });
            response.setHeader("X-Outpost-Proof", controlProof(key, nonce, body));
            response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
            response.end(body);
          };
          if (url.pathname === "/control/v1/cli") {
            const payload = parseCliControlRequest(parseJsonBytes(rawBody));
            const tokens = commandTokens(payload.argv);
            const spec = findCommandPrefix(tokens);
            if (
              payload.argv.includes("--help") ||
              payload.argv.includes("--version") ||
              spec?.execution === "cold"
            )
              throw new RequestFailure(
                400,
                "invalid-input",
                "This command must run directly on the cold path."
              );
            if (
              payload.env.OUTPOST_HOME !== undefined &&
              !path.isAbsolute(payload.env.OUTPOST_HOME)
            )
              throw new RequestFailure(400, "invalid-input", "CLI home must be absolute.");
            const callerHome = await realpath(selectedHome(payload.env)).catch(() =>
              path.resolve(selectedHome(payload.env))
            );
            if (callerHome !== home)
              throw new RequestFailure(400, "invalid-input", "CLI home mismatch.");
            if (draining) return reply({ status: "stopping" });
            if (payload.version !== cliInfo.version || payload.buildId !== cliInfo.buildId)
              return reply({
                status: "mismatch",
                version: cliInfo.version,
                buildId: cliInfo.buildId,
                active: operations.busy || activeCli.size > 0,
              });
            if (activeCli.has(payload.requestId))
              throw new RequestFailure(409, "request-conflict", "Duplicate CLI request ID.");

            touch();
            const abort = new AbortController();
            let resolveDone!: () => void;
            const done = new Promise<void>((resolve) => {
              resolveDone = resolve;
            });
            activeCli.set(payload.requestId, { abort, done });
            response.on("close", () => {
              if (!response.writableFinished) abort.abort();
            });
            response.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
            response.flushHeaders();
            let seq = 0;
            const sendFrame = (
              frame:
                | { type: "start" }
                | { type: "stdout" | "stderr"; data: string }
                | { type: "exit"; exitCode: number }
            ) => {
              if (response.destroyed || response.writableEnded) return;
              const current = seq++;
              const signedPayload =
                frame.type === "start"
                  ? ""
                  : frame.type === "exit"
                    ? String(frame.exitCode)
                    : frame.data;
              const mac = controlFrameProof(key, nonce, current, frame.type, signedPayload);
              response.write(`${JSON.stringify({ seq: current, ...frame, mac })}\n`);
            };
            const streamFor = (stream: "stdout" | "stderr") => {
              const decoder = new StringDecoder("utf8");
              const writable = new Writable({
                write(chunk, _encoding, callback) {
                  const text = decoder.write(
                    Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
                  );
                  if (text) sendFrame({ type: stream, data: text });
                  callback();
                },
                final(callback) {
                  const text = decoder.end();
                  if (text) sendFrame({ type: stream, data: text });
                  callback();
                },
              });
              return writable;
            };
            const stdoutStream = streamFor("stdout");
            const stderrStream = streamFor("stderr");
            const colorMode =
              payload.env.NO_COLOR !== undefined && payload.env.NO_COLOR !== ""
                ? false
                : payload.env.FORCE_COLOR !== undefined &&
                    payload.env.FORCE_COLOR !== "" &&
                    payload.env.FORCE_COLOR !== "0"
                  ? true
                  : payload.tty.stdoutIsTTY;
            const customConsole = new NodeConsole({
              stdout: stdoutStream,
              stderr: stderrStream,
              colorMode,
            });
            const cliInvocation: Invocation = {
              home: selectedHome(payload.env),
              cwd: payload.cwd,
              environment: Object.freeze({ ...payload.env }),
            };
            sendFrame({ type: "start" });
            let exitCode = 1;
            try {
              exitCode = await Effect.runPromise(
                runCliProgram(payload.argv, cliInfo.version).pipe(
                  Effect.provideService(Console.Console, customConsole),
                  Effect.provideService(ApplicationInvocation, cliInvocation),
                  Effect.provide(NodeServices.layer)
                ),
                { signal: abort.signal }
              );
            } catch (error) {
              if (abort.signal.aborted) exitCode = 130;
              else {
                const message = error instanceof Error ? error.message : String(error);
                sendFrame({ type: "stderr", data: `${message}\n` });
                exitCode = 1;
              }
            } finally {
              await new Promise<void>((resolve) => stdoutStream.end(resolve));
              await new Promise<void>((resolve) => stderrStream.end(resolve));
              sendFrame({ type: "exit", exitCode });
              if (!response.destroyed && !response.writableEnded) {
                await new Promise<void>((resolve) =>
                  (response as ServerResponse).end(() => resolve())
                );
              }
              touch();
              activeCli.delete(payload.requestId);
              resolveDone();
            }
            return;
          }
          if (url.pathname === "/control/v1/cli-cancel") {
            const body = parseJsonBytes(rawBody);
            if (
              typeof body !== "object" ||
              body === null ||
              Array.isArray(body) ||
              typeof (body as { requestId?: unknown }).requestId !== "string" ||
              !UUID_PATTERN.test((body as { requestId: string }).requestId)
            )
              throw new RequestFailure(400, "invalid-input", "Invalid cancellation request.");
            const entry = activeCli.get((body as { requestId: string }).requestId);
            if (entry) entry.abort.abort();
            return reply({ cancelled: Boolean(entry) });
          }
          if (JSON.stringify(parseJsonBytes(rawBody)) !== "{}")
            throw new RequestFailure(400, "invalid-input", "Empty input required.");
          if (url.pathname === "/control/v1/ping")
            return reply({
              stopping: draining,
              active: operations.busy || activeCli.size > 0,
              version: cliInfo.version,
              buildId: cliInfo.buildId,
            });
          if (url.pathname === "/control/v1/stop") {
            reply({ stopping: true, active: operations.busy || activeCli.size > 0 });
            void stop();
            return;
          }
          if (url.pathname === "/control/v1/link") {
            if (draining)
              return reply({ stopping: true, active: operations.busy || activeCli.size > 0 });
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
        if (operations.busy || activeCli.size > 0) touch();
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

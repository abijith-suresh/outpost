import { readdirSync, readFileSync } from "node:fs";
import { createServer as httpServer, type IncomingMessage } from "node:http";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { type BrowserEndpoints, type ErrorReason, failure } from "../protocol.js";
import { type Daemon, host, ownsRecord, proof, version } from "../shared/runtime.js";
import { BrowserSession, equal } from "./auth.js";
import { findOperation, prepare } from "./operations.js";

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
};

function loadUi() {
  const root = join(import.meta.dirname, "ui");
  const types: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript",
    ".css": "text/css",
    ".woff2": "font/woff2",
  };
  const assets = new Map<string, { type: string; bytes: Buffer }>();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const type = types[extname(entry.name)];
    if (!type || !entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const path = file.slice(root.length).replaceAll("\\", "/");
    assets.set(path === "/index.html" ? "/" : path, { type, bytes: readFileSync(file) });
  }
  if (!assets.has("/")) throw new Error("Missing UI");
  return assets;
}

class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly reason: ErrorReason = "invalid-arguments"
  ) {
    super(message);
  }
}

const maxBody = 1024 * 1024;
// The idle test runs the foreground daemon with a short deadline.
const idleMs = Number(process.env.OUTPOST_DAEMON_IDLE_MS) || 30 * 60_000;

async function readBody(request: IncomingMessage) {
  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers["content-type"] ?? ""))
    throw new Refusal(415, "Expected JSON.");
  const chunks: Buffer[] = [];
  let length = 0;
  // Leave the transport open long enough to send a 413, including for chunked uploads.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > maxBody) throw new Refusal(413, "Request too large.");
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))
    );
    if (body && typeof body === "object" && !Array.isArray(body))
      return body as Record<string, unknown>;
  } catch {}
  throw new Refusal(400, "Expected a JSON object.");
}

export function createServer(state: Daemon, report: (message: string, error: unknown) => void) {
  const assets = loadUi();
  const browser = new BrowserSession();
  let stopping = false;
  let active = 0;
  let idle: NodeJS.Timeout;
  const stop = () => {
    stopping = true;
    clearTimeout(idle);
    if (active === 0) server.close();
  };
  const rest = () => {
    if (stopping) stop();
    else idle = setTimeout(stop, idleMs).unref();
  };
  const server = httpServer(
    { requestTimeout: 10000, headersTimeout: 5000, connectionsCheckingInterval: 1000 },
    async (request, response) => {
      clearTimeout(idle);
      active++;
      const json = (data: unknown) => response.end(JSON.stringify(data));
      const success = (data: unknown) => json({ ok: true, data });
      const { headers, url = "" } = request;
      const authority = `${host}:${state.port}`;
      const abort = new AbortController();
      response.once("close", () => {
        if (!response.writableFinished) abort.abort();
      });
      let heartbeat: NodeJS.Timeout | undefined;
      let operationName = "request";
      try {
        for (const [name, value] of Object.entries(SECURITY_HEADERS))
          response.setHeader(name, value);
        response.setHeader("Content-Type", "application/json");
        if (
          headers.host !== authority ||
          request.headersDistinct.host?.length !== 1 ||
          (headers.origin !== undefined && headers.origin !== `http://${authority}`) ||
          headers["sec-fetch-site"] === "cross-site"
        )
          throw new Refusal(403, "Invalid local origin.", "unauthorized");
        if (request.method === "GET") {
          const nonce = /^\/api\/v1\/hello\?nonce=([a-f0-9]{64})$/.exec(url)?.[1];
          if (nonce)
            return json({ proof: proof(state.token, nonce), build: state.build, stopping });
          const asset = assets.get(url);
          if (!asset) throw new Refusal(404, "Unknown resource.");
          response.setHeader("Content-Type", asset.type);
          return response.end(asset.bytes);
        }
        if (request.method !== "POST" || !url.startsWith("/api/v1/"))
          throw new Refusal(404, "Unknown operation.");
        const body = await readBody(request);
        // A replacement may already be running. Never let two daemons accept work for one home.
        if (!ownsRecord(state)) stop();
        if (stopping) throw new Refusal(409, "Outpost is stopping.", "daemon-unavailable");
        const path = url.slice(8);
        if (path === "pair") {
          const session =
            Object.keys(body).length === 1 &&
            typeof body.proof === "string" &&
            browser.pair(body.proof);
          if (!session)
            throw new Refusal(
              401,
              "This private link was already used or has expired.",
              "unauthorized"
            );
          return success(session satisfies BrowserEndpoints["pair"]["data"]);
        }
        const authorization = headers.authorization ?? "";
        const cli = equal(authorization, `Bearer ${state.token}`);
        if (!cli && !browser.accepts(authorization))
          throw new Refusal(401, "Invalid session.", "unauthorized");
        if (path === "session" || path === "heartbeat") {
          if (cli) throw new Refusal(403, "Only the manager can do this.", "unauthorized");
          if (Object.keys(body).length) throw new Refusal(400, "Expected an empty object.");
          // Every request counts as activity, so a heartbeat only has to arrive.
          if (path === "heartbeat") return success(null);
          return success({
            version,
            userHome: homedir(),
          } satisfies BrowserEndpoints["session"]["data"]);
        }
        const operation = findOperation(path);
        if (
          !cli &&
          (path === "daemon/link" ||
            path === "daemon/stop" ||
            operation?.browser === false ||
            "environment" in body)
        )
          throw new Refusal(403, "Only the CLI can do this.", "unauthorized");
        // The manager binds every removal to the dry run the user reviewed.
        const input = body.input as Record<string, unknown> | undefined;
        if (
          !cli &&
          operation?.name === "remove" &&
          input?.dryRun === false &&
          typeof input.expect !== "string"
        )
          throw new Refusal(400, "Review the removal with a dry run first.");
        if (path === "daemon/link" || path === "daemon/stop") {
          if (Object.keys(body).length) throw new Refusal(400, "Expected an empty object.");
          if (path === "daemon/link")
            return success(`http://${authority}/#pair=${browser.issue()}`);
          stop();
          return success(null);
        }
        if (!operation) throw new Refusal(404, "Unknown operation.");
        operationName = operation.name;
        const run = prepare(operation.name, body);
        if (run._tag === "Failure") throw new Refusal(400, run.failure.message);
        if (abort.signal.aborted) return;
        response.flushHeaders();
        heartbeat = setInterval(() => response.write("\n"), 10_000);
        json(await run.success(abort.signal));
      } catch (error) {
        if (abort.signal.aborted) return;
        request.resume();
        const refusal =
          error instanceof Refusal
            ? error
            : new Refusal(500, "Operation failed.", "operation-failed");
        if (refusal.status === 500) report(`Unexpected failure in ${operationName}.`, error);
        if (!response.headersSent) response.statusCode = refusal.status;
        json({ ok: false, error: failure(refusal.reason, refusal.message) });
      } finally {
        clearInterval(heartbeat);
        if (--active === 0) rest();
      }
    }
  );
  server.once("listening", rest);
  return { server, stop };
}

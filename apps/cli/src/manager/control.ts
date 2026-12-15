import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

/**
 * The CLI-to-manager control channel. The key never crosses the wire: each request carries a
 * fresh nonce, a timestamp, and a MAC over the pathname, nonce, timestamp and exact body
 * bytes; each reply carries a MAC over the nonce and body. A captured request is therefore
 * neither replayable nor editable, and is refused outside the timestamp window. A different
 * listener that took over a stale port learns nothing reusable and cannot forge a reply.
 */
export type ControlKey = { secret: string };
export type ControlAction = "ping" | "link" | "stop" | "cli" | "cli-cancel";
export type ControlReply =
  | { kind: "ok"; data: Record<string, unknown> }
  /** Nothing listens on the port. */
  | { kind: "gone" }
  /** Something answered 200 without proving it holds this key: not our manager. */
  | { kind: "foreign" }
  /** An unsigned refusal, such as our manager's own overload 503. Never proof of staleness. */
  | { kind: "busy" }
  /** Our listener may exist but did not answer in time. */
  | { kind: "unresponsive" };

export type CliStreamRequest = {
  version: string;
  buildId: string;
  requestId: string;
  argv: readonly string[];
  cwd: string;
  env: Record<string, string | undefined>;
  tty: {
    stdoutIsTTY: boolean;
    stderrIsTTY: boolean;
    stdinIsTTY: boolean;
  };
};

export type CliControlOutcome =
  | { kind: "exit"; exitCode: number }
  | { kind: "stopping" }
  | { kind: "mismatch"; version?: string; buildId?: string; active: boolean }
  | { kind: "gone" }
  | { kind: "foreign" }
  | { kind: "busy" }
  | { kind: "unresponsive" }
  | { kind: "aborted"; started: boolean; wroteOutput: boolean; errorCode?: string };

// An ESM import of node:http builds its whole namespace, which costs more than the rest of
// the warm client's startup; the CommonJS object does not.
const { request } = process.getBuiltinModule("node:http");

const HEADER = "x-outpost-control";
/** Requests older than this (in either direction) are refused, and their nonces expire. */
export const CONTROL_TIMESTAMP_WINDOW_MS = 60_000;
const mac = (secret: string, ...parts: string[]) =>
  createHmac("sha256", Buffer.from(secret, "hex")).update(parts.join("\0")).digest("hex");
/** MAC over the request line and the exact body bytes, so an edited body cannot verify. */
export const controlRequestProof = (
  key: ControlKey,
  pathname: string,
  nonce: string,
  timestamp: string | number,
  body: Buffer
) =>
  createHmac("sha256", Buffer.from(key.secret, "hex"))
    .update(`request\0${pathname}\0${nonce}\0${timestamp}\0`)
    .update(body)
    .digest("hex");
const requestHeader = (key: ControlKey, pathname: string, body: Buffer) => {
  const nonce = randomBytes(32).toString("hex");
  const timestamp = Date.now();
  const header = `${nonce}.${timestamp}.${controlRequestProof(key, pathname, nonce, timestamp, body)}`;
  return { nonce, header };
};
const HEX = /^[0-9a-f]{64}$/;
/** Compares MACs as exact 32-byte values; anything that is not one is unequal, never a throw. */
const equal = (a: unknown, b: string) =>
  typeof a === "string" &&
  HEX.test(a) &&
  HEX.test(b) &&
  timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));

export const newControlKey = (): ControlKey => ({ secret: randomBytes(32).toString("hex") });

/**
 * Returns the request nonce when the request proves the key over this exact body within the
 * timestamp window, otherwise undefined. `seen` maps nonces to their request timestamps;
 * only expired entries are evicted, never the whole cache.
 */
export function verifyControl(
  message: IncomingMessage,
  key: ControlKey,
  pathname: string,
  seen: Map<string, number>,
  body: Buffer,
  now: number = Date.now()
): string | undefined {
  // Browser requests always carry Origin or Fetch Metadata; the CLI sends neither.
  if (
    message.method !== "POST" ||
    message.headers.origin !== undefined ||
    message.headers["sec-fetch-site"] !== undefined
  )
    return undefined;
  const value = message.headers[HEADER];
  const match =
    typeof value === "string" ? /^([0-9a-f]{64})\.(\d{1,16})\.([0-9a-f]{64})$/.exec(value) : null;
  if (!match) return undefined;
  const [, nonce, timestampText, proof] = match as unknown as [string, string, string, string];
  const timestamp = Number(timestampText);
  if (!Number.isSafeInteger(timestamp) || Math.abs(now - timestamp) > CONTROL_TIMESTAMP_WINDOW_MS)
    return undefined;
  for (const [seenNonce, seenTimestamp] of seen)
    if (now - seenTimestamp > CONTROL_TIMESTAMP_WINDOW_MS) seen.delete(seenNonce);
  if (
    seen.has(nonce) ||
    !equal(proof, controlRequestProof(key, pathname, nonce, timestampText, body))
  )
    return undefined;
  seen.set(nonce, timestamp);
  return nonce;
}

export const controlProof = (key: ControlKey, nonce: string, body: string) =>
  mac(key.secret, "reply", nonce, body);

export const controlFrameProof = (
  key: ControlKey,
  nonce: string,
  seq: number,
  type: "start" | "stdout" | "stderr" | "exit",
  payload: string
) => mac(key.secret, "cli-frame", nonce, String(seq), type, payload);

export function sendControl(
  port: number,
  key: ControlKey,
  action: "ping" | "link" | "stop" | "cli-cancel",
  timeoutMs = 3000,
  payload: Record<string, unknown> = {}
): Promise<ControlReply> {
  const pathname = `/control/v1/${action}`;
  const body = JSON.stringify(payload);
  const { nonce, header } = requestHeader(key, pathname, Buffer.from(body, "utf8"));
  return new Promise((resolve) => {
    let settled = false;
    const done = (reply: ControlReply) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      outgoing.destroy();
      resolve(reply);
    };
    const timer = setTimeout(() => done({ kind: "unresponsive" }), timeoutMs);
    const outgoing = request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method: "POST",
        agent: false,
        headers: {
          Host: `127.0.0.1:${port}`,
          Connection: "close",
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          [HEADER]: header,
        },
      },
      (incoming) => {
        // Our manager signs every control reply it reaches. An unsigned refusal can come from
        // its own overload or stopping guards, so it never counts as proof of a stale listener.
        if (incoming.statusCode !== 200) return done({ kind: "busy" });
        const chunks: Buffer[] = [];
        let size = 0;
        incoming.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 8192) done({ kind: "foreign" });
          else chunks.push(chunk);
        });
        incoming.on("error", () => done({ kind: "unresponsive" }));
        incoming.on("end", () => {
          try {
            const text = Buffer.concat(chunks).toString("utf8");
            if (!equal(incoming.headers["x-outpost-proof"], controlProof(key, nonce, text)))
              return done({ kind: "foreign" });
            const parsed = JSON.parse(text) as { ok?: unknown; data?: unknown };
            if (parsed.ok !== true || typeof parsed.data !== "object" || parsed.data === null)
              return done({ kind: "foreign" });
            done({ kind: "ok", data: parsed.data as Record<string, unknown> });
          } catch {
            done({ kind: "foreign" });
          }
        });
      }
    );
    outgoing.on("error", (error: NodeJS.ErrnoException) =>
      done(error.code === "ECONNREFUSED" ? { kind: "gone" } : { kind: "unresponsive" })
    );
    outgoing.end(body);
  });
}

export function sendCliControl(
  port: number,
  key: ControlKey,
  payload: CliStreamRequest,
  handlers: {
    onStdout: (chunk: string) => void;
    onStderr: (chunk: string) => void;
    onHandle?: (abort: () => void) => void;
    connectTimeoutMs?: number;
  }
): Promise<CliControlOutcome> {
  const pathname = "/control/v1/cli";
  const body = JSON.stringify(payload);
  const { nonce, header } = requestHeader(key, pathname, Buffer.from(body, "utf8"));
  return new Promise((resolve) => {
    let settled = false;
    let started = false;
    let wroteOutput = false;
    let expectedSeq = 0;
    let lineBuffer = "";
    const finish = (outcome: CliControlOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(connectTimer);
      outgoing.destroy();
      resolve(outcome);
    };
    const connectTimer = setTimeout(
      () => finish({ kind: "unresponsive" }),
      handlers.connectTimeoutMs ?? 3000
    );
    const outgoing = request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method: "POST",
        agent: false,
        headers: {
          Host: `127.0.0.1:${port}`,
          Connection: "close",
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          [HEADER]: header,
        },
      },
      (incoming) => {
        clearTimeout(connectTimer);
        if (incoming.statusCode !== 200) {
          return finish({ kind: incoming.statusCode === 404 ? "busy" : "busy" });
        }
        const contentType = incoming.headers["content-type"] ?? "";
        if (!contentType.startsWith("application/x-ndjson")) {
          // Single signed JSON control reply (e.g. version mismatch or stopping).
          const chunks: Buffer[] = [];
          let size = 0;
          incoming.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > 8192) finish({ kind: "foreign" });
            else chunks.push(chunk);
          });
          incoming.on("error", () => finish({ kind: "unresponsive" }));
          incoming.on("end", () => {
            try {
              const text = Buffer.concat(chunks).toString("utf8");
              if (!equal(incoming.headers["x-outpost-proof"], controlProof(key, nonce, text)))
                return finish({ kind: "foreign" });
              const parsed = JSON.parse(text) as { ok?: unknown; data?: Record<string, unknown> };
              if (parsed.ok !== true || typeof parsed.data !== "object" || parsed.data === null)
                return finish({ kind: "foreign" });
              if (parsed.data.status === "stopping") return finish({ kind: "stopping" });
              if (parsed.data.status === "mismatch")
                return finish({
                  kind: "mismatch",
                  version:
                    typeof parsed.data.version === "string" ? parsed.data.version : undefined,
                  buildId:
                    typeof parsed.data.buildId === "string" ? parsed.data.buildId : undefined,
                  active: parsed.data.active === true,
                });
              return finish({ kind: "foreign" });
            } catch {
              return finish({ kind: "foreign" });
            }
          });
          return;
        }

        const processLine = (line: string): CliControlOutcome | undefined => {
          if (!line) return undefined;
          let frame: Record<string, unknown>;
          try {
            frame = JSON.parse(line) as Record<string, unknown>;
          } catch {
            return { kind: "foreign" };
          }
          if (frame.seq !== expectedSeq) return { kind: "foreign" };
          expectedSeq++;
          const type = frame.type;
          if (type === "start") {
            if (!equal(frame.mac, controlFrameProof(key, nonce, frame.seq as number, "start", "")))
              return { kind: "foreign" };
            started = true;
            return undefined;
          }
          if (type === "stdout" || type === "stderr") {
            if (typeof frame.data !== "string") return { kind: "foreign" };
            if (
              !equal(
                frame.mac,
                controlFrameProof(key, nonce, frame.seq as number, type, frame.data)
              )
            )
              return { kind: "foreign" };
            wroteOutput = true;
            if (type === "stdout") handlers.onStdout(frame.data);
            else handlers.onStderr(frame.data);
            return undefined;
          }
          if (type === "exit") {
            if (!Number.isSafeInteger(frame.exitCode)) return { kind: "foreign" };
            if (
              !equal(
                frame.mac,
                controlFrameProof(key, nonce, frame.seq as number, "exit", String(frame.exitCode))
              )
            )
              return { kind: "foreign" };
            return { kind: "exit", exitCode: frame.exitCode as number };
          }
          return { kind: "foreign" };
        };

        incoming.setEncoding("utf8");
        incoming.on("data", (chunk: string) => {
          lineBuffer += chunk;
          let newline = lineBuffer.indexOf("\n");
          while (newline !== -1) {
            const line = lineBuffer.slice(0, newline);
            lineBuffer = lineBuffer.slice(newline + 1);
            const outcome = processLine(line);
            if (outcome) return finish(outcome);
            newline = lineBuffer.indexOf("\n");
          }
        });
        incoming.on("error", (error: NodeJS.ErrnoException) =>
          finish({ kind: "aborted", started, wroteOutput, errorCode: error.code })
        );
        incoming.on("end", () => {
          if (lineBuffer.length > 0) {
            const outcome = processLine(lineBuffer);
            lineBuffer = "";
            if (outcome) return finish(outcome);
          }
          // Stream ended without a signed exit frame (e.g. daemon killed mid-request).
          finish({ kind: "aborted", started, wroteOutput });
        });
      }
    );
    handlers.onHandle?.(() => outgoing.destroy());
    outgoing.on("error", (error: NodeJS.ErrnoException) => {
      if (started || wroteOutput) {
        return finish({ kind: "aborted", started, wroteOutput, errorCode: error.code });
      }
      return finish(error.code === "ECONNREFUSED" ? { kind: "gone" } : { kind: "unresponsive" });
    });
    outgoing.end(body);
  });
}

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { type IncomingMessage, request } from "node:http";

/**
 * The CLI-to-manager control channel. The key never crosses the wire: each request carries a
 * fresh nonce and its MAC, and each reply carries a MAC over the nonce and body. A different
 * listener that took over a stale port learns nothing reusable and cannot forge a reply.
 */
export type ControlKey = { secret: string };
export type ControlAction = "ping" | "link" | "stop";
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

const HEADER = "x-outpost-control";
const mac = (secret: string, ...parts: string[]) =>
  createHmac("sha256", Buffer.from(secret, "hex")).update(parts.join("\0")).digest("hex");
const HEX = /^[0-9a-f]{64}$/;
/** Compares MACs as exact 32-byte values; anything that is not one is unequal, never a throw. */
const equal = (a: unknown, b: string) =>
  typeof a === "string" &&
  HEX.test(a) &&
  HEX.test(b) &&
  timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));

export const newControlKey = (): ControlKey => ({ secret: randomBytes(32).toString("hex") });

/** Returns the request nonce when the request proves the key, otherwise undefined. */
export function verifyControl(
  message: IncomingMessage,
  key: ControlKey,
  pathname: string,
  seen: Set<string>
): string | undefined {
  // Browser requests always carry Origin or Fetch Metadata; the CLI sends neither.
  if (
    message.method !== "POST" ||
    message.headers.origin !== undefined ||
    message.headers["sec-fetch-site"] !== undefined
  )
    return undefined;
  const value = message.headers[HEADER];
  const match = typeof value === "string" ? /^([0-9a-f]{64})\.([0-9a-f]{64})$/.exec(value) : null;
  if (!match) return undefined;
  const [, nonce, proof] = match as unknown as [string, string, string];
  if (seen.has(nonce) || !equal(proof, mac(key.secret, "request", pathname, nonce)))
    return undefined;
  if (seen.size >= 4096) seen.clear();
  seen.add(nonce);
  return nonce;
}

export const controlProof = (key: ControlKey, nonce: string, body: string) =>
  mac(key.secret, "reply", nonce, body);

export function sendControl(
  port: number,
  key: ControlKey,
  action: ControlAction,
  timeoutMs = 3000
): Promise<ControlReply> {
  const pathname = `/control/v1/${action}`;
  const nonce = randomBytes(32).toString("hex");
  const body = "{}";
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
          [HEADER]: `${nonce}.${mac(key.secret, "request", pathname, nonce)}`,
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

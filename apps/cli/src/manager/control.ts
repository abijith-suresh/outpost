import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { ClientRequest, IncomingMessage } from "node:http";

/**
 * The CLI-to-manager control channel. The key never crosses the wire: each request carries a
 * fresh nonce, a timestamp, and a MAC over the pathname, nonce, timestamp and exact body
 * bytes; each reply carries a MAC over the nonce and body. A captured request is therefore
 * neither replayable nor editable, and is refused outside the timestamp window. A different
 * listener that took over a stale port learns nothing reusable and cannot forge a reply.
 */
export type ControlKey = { secret: string };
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
  | { kind: "mismatch"; active: boolean }
  | { kind: "gone" }
  | { kind: "foreign" }
  | { kind: "busy" }
  | { kind: "unresponsive" }
  | { kind: "aborted"; started: boolean; wroteOutput: boolean };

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

type Failure = { kind: "gone" | "foreign" | "busy" | "unresponsive" };
const FOREIGN = { kind: "foreign" } as const;

/**
 * POSTs one signed control request and settles exactly once. `onResponse` interprets a 200
 * reply; any other status is our own manager's unsigned refusal, never proof of staleness.
 * The timer runs until `onResponse` clears it or the outcome settles.
 */
function post<T extends { kind: string }>(
  port: number,
  key: ControlKey,
  action: string,
  payload: unknown,
  timeoutMs: number,
  onResponse: (
    incoming: IncomingMessage,
    nonce: string,
    finish: (outcome: T | Failure) => void,
    clearTimer: () => void
  ) => void,
  onError: (error: NodeJS.ErrnoException) => T | Failure = (error) => ({
    kind: error.code === "ECONNREFUSED" ? "gone" : "unresponsive",
  }),
  onRequest?: (outgoing: ClientRequest) => void
): Promise<T | Failure> {
  const pathname = `/control/v1/${action}`;
  const body = JSON.stringify(payload);
  const { nonce, header } = requestHeader(key, pathname, Buffer.from(body, "utf8"));
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: T | Failure) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      outgoing.destroy();
      resolve(outcome);
    };
    const timer = setTimeout(() => finish({ kind: "unresponsive" }), timeoutMs);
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
      (incoming) =>
        incoming.statusCode === 200
          ? onResponse(incoming, nonce, finish, () => clearTimeout(timer))
          : finish({ kind: "busy" })
    );
    onRequest?.(outgoing);
    outgoing.on("error", (error: NodeJS.ErrnoException) => finish(onError(error)));
    outgoing.end(body);
  });
}

/** Reads a reply body of at most 8 KiB and returns its data only if it proves the key. */
function readSignedReply(
  incoming: IncomingMessage,
  key: ControlKey,
  nonce: string,
  finish: (outcome: Failure) => void,
  onData: (data: Record<string, unknown>) => void
): void {
  const chunks: Buffer[] = [];
  let size = 0;
  incoming.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > 8192) finish(FOREIGN);
    else chunks.push(chunk);
  });
  incoming.on("error", () => finish({ kind: "unresponsive" }));
  incoming.on("end", () => {
    const text = Buffer.concat(chunks).toString("utf8");
    if (!equal(incoming.headers["x-outpost-proof"], controlProof(key, nonce, text)))
      return finish(FOREIGN);
    let parsed: { ok?: unknown; data?: unknown } | null;
    try {
      parsed = JSON.parse(text);
    } catch {
      return finish(FOREIGN);
    }
    if (parsed?.ok !== true || typeof parsed.data !== "object" || parsed.data === null)
      return finish(FOREIGN);
    onData(parsed.data as Record<string, unknown>);
  });
}

export function sendControl(
  port: number,
  key: ControlKey,
  action: "ping" | "link" | "stop" | "cli-cancel",
  timeoutMs = 3000,
  payload: Record<string, unknown> = {}
): Promise<ControlReply> {
  return post<ControlReply>(port, key, action, payload, timeoutMs, (incoming, nonce, finish) =>
    readSignedReply(incoming, key, nonce, finish, (data) => finish({ kind: "ok", data }))
  );
}

type Frame = { seq?: unknown; type?: unknown; data?: unknown; exitCode?: unknown; mac?: unknown };
type FrameType = "start" | "stdout" | "stderr" | "exit";

/** The signed payload of a well-formed frame, or undefined. */
function framePayload(frame: Frame): string | undefined {
  if (frame.type === "start") return "";
  if ((frame.type === "stdout" || frame.type === "stderr") && typeof frame.data === "string")
    return frame.data;
  if (frame.type === "exit" && Number.isSafeInteger(frame.exitCode)) return String(frame.exitCode);
  return undefined;
}

/**
 * Runs a CLI command on the manager. The reply is either one signed JSON control reply
 * (stopping or version mismatch) or an NDJSON stream of signed, sequenced frames ending in an
 * exit frame. The connect timeout stops applying once the manager answers.
 */
export function sendCliControl(
  port: number,
  key: ControlKey,
  payload: CliStreamRequest,
  handlers: {
    onStdout: (chunk: string) => void;
    onStderr: (chunk: string) => void;
    onHandle?: (abort: () => void) => void;
  }
): Promise<CliControlOutcome> {
  let started = false;
  let wroteOutput = false;
  return post<CliControlOutcome>(
    port,
    key,
    "cli",
    payload,
    3000,
    (incoming, nonce, finish, clearTimer) => {
      clearTimer();
      if (!(incoming.headers["content-type"] ?? "").startsWith("application/x-ndjson"))
        return readSignedReply(incoming, key, nonce, finish, (data) =>
          finish(
            data.status === "stopping"
              ? { kind: "stopping" }
              : data.status === "mismatch"
                ? { kind: "mismatch", active: data.active === true }
                : FOREIGN
          )
        );

      let expectedSeq = 0;
      const processLine = (line: string): CliControlOutcome | undefined => {
        if (!line) return undefined;
        let frame: Frame | null;
        try {
          frame = JSON.parse(line);
        } catch {
          return FOREIGN;
        }
        const signed = frame === null ? undefined : framePayload(frame);
        if (
          frame === null ||
          signed === undefined ||
          frame.seq !== expectedSeq ||
          !equal(
            frame.mac,
            controlFrameProof(key, nonce, expectedSeq, frame.type as FrameType, signed)
          )
        )
          return FOREIGN;
        expectedSeq++;
        if (frame.type === "exit") return { kind: "exit", exitCode: frame.exitCode as number };
        if (frame.type === "start") started = true;
        else {
          wroteOutput = true;
          (frame.type === "stdout" ? handlers.onStdout : handlers.onStderr)(signed);
        }
        return undefined;
      };

      let lineBuffer = "";
      incoming.setEncoding("utf8");
      incoming.on("data", (chunk: string) => {
        lineBuffer += chunk;
        let newline = lineBuffer.indexOf("\n");
        while (newline !== -1) {
          const outcome = processLine(lineBuffer.slice(0, newline));
          if (outcome) return finish(outcome);
          lineBuffer = lineBuffer.slice(newline + 1);
          newline = lineBuffer.indexOf("\n");
        }
      });
      incoming.on("error", () => finish({ kind: "aborted", started, wroteOutput }));
      incoming.on("end", () =>
        // Without a signed exit frame the manager stopped mid-request.
        finish(processLine(lineBuffer) ?? { kind: "aborted", started, wroteOutput })
      );
    },
    (error) =>
      started || wroteOutput
        ? { kind: "aborted", started, wroteOutput }
        : { kind: error.code === "ECONNREFUSED" ? "gone" : "unresponsive" },
    (outgoing) => handlers.onHandle?.(() => outgoing.destroy())
  );
}

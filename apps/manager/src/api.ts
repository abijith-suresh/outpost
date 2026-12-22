import { createSignal, onCleanup, untrack } from "solid-js";
import type {
  BrowserEndpoints,
  Operations,
  OutpostFailure,
  Reply,
} from "../../cli/src/protocol.js";

type Endpoints = Operations & BrowserEndpoints;
type Name = keyof Endpoints;

export type Session = { bearer: string; version: string; userHome: string };
export type Connection =
  | { state: "starting" }
  | { state: "unpaired"; linkRefused?: boolean }
  | { state: "ready"; session: Session }
  | { state: "stopped" };

const [connection, setConnection] = createSignal<Connection>({ state: "starting" });
const [token, setToken] = createSignal<string | undefined>(stored());

export { connection };
export function session() {
  const current = connection();
  return current.state === "ready" ? current.session : undefined;
}

/** The bearer lives in this origin's storage, so reloads and new tabs stay signed in. */
const KEY = "outpost-session";
function stored() {
  try {
    return localStorage.getItem(KEY) ?? undefined;
  } catch {
    return undefined;
  }
}
function store(bearer: string | undefined) {
  try {
    if (bearer) localStorage.setItem(KEY, bearer);
    else localStorage.removeItem(KEY);
  } catch {
    // Storage may be blocked. The session then lasts only for this page.
  }
}

export class ApiError extends Error {
  constructor(
    readonly failure: OutpostFailure,
    readonly status: number
  ) {
    super(failure.message);
  }
}

export function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : "Can't reach Outpost.";
}

const isAbort = (error: unknown) => error instanceof DOMException && error.name === "AbortError";
const isSessionLost = (error: unknown) =>
  !isAbort(error) &&
  (!(error instanceof ApiError) ||
    error.status === 401 ||
    error.failure.reason === "daemon-unavailable");
const browserOnly = new Set<Name>(["pair", "session", "heartbeat"]);

async function send<N extends Name>(
  name: N,
  input: Endpoints[N]["input"],
  bearer: string | undefined,
  signal?: AbortSignal
): Promise<Endpoints[N]["data"]> {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (bearer) headers.set("Authorization", `Bearer ${bearer}`);
  const response = await fetch(`/api/v1/${name.replaceAll(" ", "/")}`, {
    method: "POST",
    headers,
    body: JSON.stringify(browserOnly.has(name) ? input : { input }),
    signal,
    redirect: "error",
  });
  const reply: Reply<Endpoints[N]["data"]> = await response.json();
  if (reply.ok) return reply.data;
  throw new ApiError(reply.error, response.status);
}

function clearStored(bearer: string) {
  if (untrack(token) === bearer) setToken(undefined);
  if (stored() === bearer) store(undefined);
}

/** Outpost stopped, or its session ended with it. Either way this page has to be reopened. */
function lost(current: Session) {
  if (untrack(session) !== current) return;
  clearStored(current.bearer);
  setConnection({ state: "stopped" });
}

export async function call<N extends Exclude<Name, "pair">>(
  name: N,
  input: Endpoints[N]["input"],
  signal?: AbortSignal
): Promise<Endpoints[N]["data"]> {
  const current = untrack(session);
  try {
    return await send(name, input, current?.bearer, signal);
  } catch (error) {
    if (current && isSessionLost(error)) lost(current);
    throw error;
  }
}

/** Pairs with a link's proof, if the URL has one, then checks the stored session. */
export async function connect() {
  const proof = new URLSearchParams(location.hash.slice(1)).get("pair");
  if (proof) history.replaceState(null, "", location.pathname + location.search);
  let linkRefused = false;
  let bearer: string | undefined;
  if (proof) {
    try {
      bearer = (await send("pair", { proof }, undefined)).bearer;
      setToken(bearer);
      store(bearer);
    } catch (error) {
      if (!(error instanceof ApiError)) return setConnection({ state: "stopped" });
      linkRefused = true;
    }
  }
  bearer ??= untrack(token) ?? stored();
  if (!bearer) return setConnection({ state: "unpaired", linkRefused });
  setToken(bearer);
  try {
    const info = await send("session", {}, bearer);
    setConnection({ state: "ready", session: { bearer, ...info } });
  } catch (error) {
    if (isSessionLost(error)) clearStored(bearer);
    // A stored session that no longer works means the Outpost that issued it has stopped.
    setConnection(linkRefused ? { state: "unpaired", linkRefused } : { state: "stopped" });
  }
}

/** Reconnects when a new link is opened in this tab or another tab signs in. */
export function watchConnection() {
  const pairAgain = () => {
    if (location.hash.includes("pair=")) void connect();
  };
  const storageChanged = (event: StorageEvent) => {
    if (event.key === KEY && event.newValue && untrack(connection).state !== "ready") {
      setToken(event.newValue);
      void connect();
    }
  };
  window.addEventListener("hashchange", pairAgain);
  window.addEventListener("storage", storageChanged);
  onCleanup(() => {
    window.removeEventListener("hashchange", pairAgain);
    window.removeEventListener("storage", storageChanged);
  });
}

/** A visible tab keeps Outpost running; hidden tabs send nothing, so the idle stop still applies. */
export function keepAlive(interval = 60_000) {
  let timer: number | undefined;
  const beat = () => void call("heartbeat", {}).catch(() => undefined);
  const update = () => {
    clearInterval(timer);
    timer = undefined;
    if (document.hidden) return;
    beat();
    timer = window.setInterval(beat, interval);
  };
  update();
  document.addEventListener("visibilitychange", update);
  onCleanup(() => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", update);
  });
}

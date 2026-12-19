import { createSignal, untrack } from "solid-js";
import type { Operations, OutpostFailure, Reply } from "../../cli/src/protocol.js";

type Session = { bearer: string; expiresAt: string };
type BrowserOperations = Omit<Operations, "remove"> & {
  pair: { input: { proof: string }; data: Session };
  "daemon stop": { input: Record<string, never>; data: null };
};

export const [session, setSession] = createSignal<Session | null>();

export class ApiError extends Error {
  constructor(readonly failure: OutpostFailure) {
    super(failure.message);
  }
}

export function errorMessage(error: unknown) {
  return error instanceof ApiError
    ? error.message
    : "The manager did not answer. Check that it is still running, then retry.";
}

export async function call<Name extends keyof BrowserOperations>(
  name: Name,
  input: BrowserOperations[Name]["input"],
  signal?: AbortSignal
): Promise<BrowserOperations[Name]["data"]> {
  const auth = name === "pair" ? undefined : untrack(session);
  const headers = new Headers({ "Content-Type": "application/json" });
  if (auth) headers.set("Authorization", `Bearer ${auth.bearer}`);
  const response = await fetch(`/api/v1/${name.replaceAll(" ", "/")}`, {
    method: "POST",
    headers,
    body: JSON.stringify(name === "pair" || name === "daemon stop" ? input : { input }),
    signal,
    redirect: "error",
  });
  const reply: Reply<BrowserOperations[Name]["data"]> = await response.json();
  if (reply.ok) return reply.data;
  if (reply.error.reason === "unauthorized" && auth && auth === session()) setSession(null);
  throw new ApiError(reply.error);
}

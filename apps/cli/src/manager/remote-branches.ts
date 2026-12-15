import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ApplicationInvocation, type Invocation } from "../application/context.js";
import type { RecordedInventory } from "../application/inventory.js";
import {
  remoteBranchesForRepository,
  remoteBranchesForSource,
} from "../application/repositories.js";
import { ERROR_REASONS, type ErrorReason } from "../error-reasons.js";
import { RequestFailure } from "./security.js";

/** The picker never needs more; a longer list stays searchable by typing an exact name. */
export const BRANCH_LIMIT = 1000;
/** Listings run concurrently with actions, so keep them few. Each one is bounded by Git's timeout. */
const CONCURRENT_LISTINGS = 2;

const Query = Schema.Union([
  Schema.Struct({
    source: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
    remote: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.Struct({ handle: Schema.String.check(Schema.isPattern(/^[0-9a-f-]{36}$/)) }),
]);

export type BranchListing = { branches: string[]; head: string | null; truncated: boolean };

const reasonOf = (error: unknown): ErrorReason | undefined =>
  typeof error === "object" &&
  error !== null &&
  "reason" in error &&
  ERROR_REASONS.includes(error.reason as ErrorReason)
    ? (error.reason as ErrorReason)
    : undefined;
const messageOf = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error
    ? String(error.message).slice(0, 600)
    : "";

/**
 * Lists the live branches of a remote for the base picker: read-only, on demand, never cached.
 * Closing the request stops the Git child, so an abandoned listing does not linger.
 */
export class RemoteBranchListings {
  private running = 0;
  constructor(
    private readonly inventory: RecordedInventory,
    private readonly context: Invocation
  ) {}
  async list(body: unknown, signal: AbortSignal): Promise<BranchListing> {
    let query: typeof Query.Type;
    try {
      query = Schema.decodeUnknownSync(Query)(body, { onExcessProperty: "error" });
    } catch {
      throw new RequestFailure(400, "invalid-input", "Invalid branch listing input.");
    }
    let effect: ReturnType<typeof remoteBranchesForSource>;
    if ("handle" in query) {
      const id = this.inventory.resolve(query.handle, "repo");
      if (!id)
        throw new RequestFailure(400, "invalid-input", "Unknown repository. Reload and try again.");
      effect = remoteBranchesForRepository(id);
    } else {
      effect = remoteBranchesForSource(query.source.trim(), query.remote?.trim() || undefined);
    }
    if (this.running >= CONCURRENT_LISTINGS)
      throw new RequestFailure(409, "busy", "Branch listings are already running. Retry shortly.");
    this.running++;
    try {
      const outcome = await Effect.runPromise(
        effect.pipe(
          Effect.match({
            onFailure: (error) => ({ ok: false as const, error }),
            onSuccess: (data) => ({ ok: true as const, data }),
          }),
          Effect.provideService(ApplicationInvocation, this.context),
          Effect.provide(NodeServices.layer)
        ),
        { signal }
      );
      if (outcome.ok)
        return {
          branches: outcome.data.branches.slice(0, BRANCH_LIMIT),
          head: outcome.data.head,
          truncated: outcome.data.truncated || outcome.data.branches.length > BRANCH_LIMIT,
        };
      const reason = reasonOf(outcome.error);
      const message = messageOf(outcome.error) || "Could not list the remote's branches.";
      if (reason === "fetch-failed") throw new RequestFailure(502, "remote-unreachable", message);
      if (reason === "invalid-arguments" || reason === "ambiguous-remote")
        throw new RequestFailure(400, "invalid-input", message);
      if (reason === "repo-missing")
        throw new RequestFailure(409, "stale-state", `${message} Reload and try again.`);
      throw new RequestFailure(409, "inspection-unavailable", message);
    } finally {
      this.running--;
    }
  }
}

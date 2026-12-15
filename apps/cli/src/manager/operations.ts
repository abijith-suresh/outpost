import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ApplicationInvocation, type Invocation, InvocationError } from "../application/context.js";
import { type RecordedInventory, setExtraInstructions } from "../application/inventory.js";
import { addRepository, removeRepository, setRepository } from "../application/repositories.js";
import { setConfig } from "../application/settings.js";
import { createWorkspace } from "../application/workspace-create.js";
import { workspaceStatus } from "../application/workspace-status.js";
import { ERROR_REASONS, type ErrorReason } from "../error-reasons.js";
import { RequestFailure } from "./security.js";

const text = Schema.String.check(Schema.isMaxLength(4096));
const name = Schema.String.check(Schema.isMaxLength(256));
const handle = Schema.String.check(Schema.isPattern(/^[0-9a-f-]{36}$/));
const revision = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const tags = Schema.Array(name).check(Schema.isMaxLength(128));
const Action = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("add-repository"),
    source: text,
    id: Schema.optional(name),
    remote: Schema.optional(name),
    base: Schema.optional(name),
    tags,
  }),
  Schema.Struct({
    kind: Schema.Literal("set-repository"),
    handle,
    base: Schema.optional(name),
    clearBase: Schema.Boolean,
    add: tags,
    remove: tags,
  }),
  Schema.Struct({ kind: Schema.Literal("unregister"), handle }),
  Schema.Struct({
    kind: Schema.Literal("create-workspace"),
    ticket: name,
    selection: Schema.Struct({
      handles: Schema.Array(handle).check(Schema.isMaxLength(128)),
      tags,
    }),
    type: Schema.optional(name),
    branch: Schema.optional(name),
    base: Schema.optional(name),
    offline: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("inspect-workspace"), handle }),
  Schema.Struct({ kind: Schema.Literal("set-future-root"), absolutePath: text }),
  Schema.Struct({
    kind: Schema.Literal("set-instructions"),
    text: Schema.String.check(Schema.isMaxLength(65536)),
  }),
  Schema.Struct({ kind: Schema.Literal("clear-instructions") }),
]);
const Submission = Schema.Struct({ requestId: handle, revision, operation: Action });
type Action = typeof Action.Type;

export type StatusMember = {
  id: string;
  state: "pending" | "active" | "retained";
  worktree: "present" | "missing" | "foreign" | "unknown" | "none";
  branch: string | null;
  expectedBranch: string;
  changes: {
    staged: number;
    unstaged: number;
    untracked: number;
    conflicted: number;
    ignored: number;
  } | null;
  blockers: Array<{ code: string; message: string }>;
};
export type OperationResult =
  | { kind: "workspace-created"; ticket: string; branch: string; memberCount: number }
  | {
      kind: "workspace-status";
      checkedAt: string;
      ticket: string;
      branch: string;
      ready: boolean;
      agents: "missing" | "generated" | "modified";
      members: StatusMember[];
    };
export type OperationState = {
  id: string;
  state: "accepted" | "running" | "draining" | "succeeded" | "failed" | "unknown";
  message?: string;
  /** Stable Outpost error reason when the action was refused. */
  reason?: ErrorReason;
  result?: OperationResult;
};
type Outcome = { message: string; result?: OperationResult };
type LedgerEntry = {
  input: string;
  result: OperationState;
  abort: AbortController;
  done: Promise<void>;
  admitted: Promise<void>;
  error?: RequestFailure;
};

const staleFailure = () =>
  new RequestFailure(
    409,
    "stale-state",
    "State changed. Reload before deliberately submitting again."
  );
const domainReason = (error: unknown): ErrorReason | undefined =>
  typeof error === "object" &&
  error !== null &&
  "reason" in error &&
  ERROR_REASONS.includes(error.reason as ErrorReason)
    ? (error.reason as ErrorReason)
    : undefined;
const domainMessage = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "message" in error &&
  typeof error.message === "string" &&
  error.message
    ? error.message.slice(0, 2000)
    : undefined;
/** After admission these reasons can follow a partial change; the outcome is not proven. */
const UNPROVEN: ReadonlySet<ErrorReason> = new Set(["operation-failed", "invalid-state"]);

/** Lifetime is the process instance, deliberately independent of browser sessions. */
export class ManagerOperations {
  private readonly ledger = new Map<string, LedgerEntry>();
  private active = false;
  private stopping = false;
  constructor(
    readonly inventory: RecordedInventory,
    readonly context: Invocation
  ) {}
  get(id: string) {
    const record = this.ledger.get(id);
    if (!record)
      throw new RequestFailure(
        404,
        "operation-missing",
        "No operation with this ID is recorded in this manager instance."
      );
    return { ...record.result };
  }
  async submit(raw: unknown) {
    let input: typeof Submission.Type;
    try {
      input = Schema.decodeUnknownSync(Submission)(raw, { onExcessProperty: "error" });
    } catch {
      throw new RequestFailure(400, "invalid-input", "Invalid operation input.");
    }
    const canonical = JSON.stringify({ revision: input.revision, operation: input.operation });
    const old = this.ledger.get(input.requestId);
    if (old) {
      if (old.input !== canonical)
        throw new RequestFailure(
          409,
          "request-conflict",
          "This request ID belongs to different input."
        );
      await old.admitted;
      if (old.error) throw old.error;
      return { ...old.result };
    }
    if (this.active || this.stopping)
      throw new RequestFailure(
        409,
        "busy",
        "Another action is active or this manager is stopping."
      );
    if (this.ledger.size >= 128)
      throw new RequestFailure(
        409,
        "operation-limit",
        "This manager reached its operation limit. Inspect results before explicitly restarting."
      );
    const abort = new AbortController();
    const result: OperationState = { id: input.requestId, state: "accepted" };
    let acknowledge!: () => void;
    const admission = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    const record: LedgerEntry = {
      input: canonical,
      result,
      abort,
      done: Promise.resolve(),
      admitted: admission,
    };
    this.ledger.set(input.requestId, record);
    this.active = true;
    let admitted = false;
    let failure: unknown;
    const admit = () => {
      admitted = true;
      acknowledge();
    };
    const refuse = (error: RequestFailure) => {
      record.error = error;
      return new InvocationError({ message: error.message });
    };
    const read = input.operation.kind === "inspect-workspace";
    const context: Invocation = {
      ...this.context,
      // Runs inside the home lock, immediately before the first write.
      beforeMutation: this.inventory.checkRevision(input.revision).pipe(
        Effect.tapError(() => Effect.sync(() => refuse(staleFailure()))),
        Effect.tap(() => Effect.sync(admit))
      ),
    };
    result.state = "running";
    record.done = Effect.runPromise(
      this.execute(input.operation, input.revision, admit, refuse).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            failure = error;
            if (admitted || record.error) return;
            const reason = domainReason(error);
            const message = domainMessage(error) ?? "Input was refused.";
            if (reason === "invalid-arguments")
              record.error = new RequestFailure(400, "invalid-input", message);
            else if (reason === "lock-held")
              record.error = new RequestFailure(
                409,
                "busy",
                "The selected home is busy. Retry after the current operation finishes."
              );
          })
        ),
        Effect.provideService(ApplicationInvocation, context),
        Effect.provide(NodeServices.layer)
      ),
      { signal: abort.signal }
    )
      .then(
        (outcome) => {
          result.state = "succeeded";
          result.message = outcome.message;
          if (outcome.result) result.result = outcome.result;
        },
        () => {
          const reason = domainReason(failure);
          if (reason) result.reason = reason;
          const message = domainMessage(failure);
          if (read || !admitted || (reason && !UNPROVEN.has(reason))) {
            result.state = "failed";
            result.message =
              message ??
              (abort.signal.aborted
                ? "Cancelled before any change was made."
                : "Action refused. Reload recorded state and try again.");
          } else {
            result.state = "unknown";
            result.message = `${message ? `${message} ` : ""}The action did not complete normally. Preserve state and inspect with outpost status or outpost doctor before retrying.`;
          }
        }
      )
      .finally(() => {
        this.active = false;
        acknowledge();
      });
    await admission;
    if (record.error) throw record.error;
    return { ...result };
  }
  private execute(
    action: Action,
    revision: string,
    admit: () => void,
    refuse: (error: RequestFailure) => InvocationError
  ) {
    return Effect.gen({ self: this }, function* () {
      // Early refusal against a fresh read; the authoritative check repeats inside the lock.
      const view = yield* this.inventory.read();
      if (view.state === "invalid")
        return yield* refuse(
          new RequestFailure(
            409,
            "unsupported-state",
            view.notice ?? "Recorded state cannot be used by this release."
          )
        );
      if (view.revision !== revision) return yield* refuse(staleFailure());
      const invalidSelection = () =>
        refuse(
          new RequestFailure(400, "invalid-input", "Invalid selection. Reload and try again.")
        );
      const repository = (selected: string) => {
        const id = this.inventory.resolve(selected, "repo");
        return id && view.repositories.some((repo) => repo.id === id) ? id : undefined;
      };
      switch (action.kind) {
        case "add-repository": {
          const added = yield* addRepository({
            source: action.source,
            ...(action.id ? { id: action.id } : {}),
            ...(action.remote ? { remote: action.remote } : {}),
            ...(action.base ? { base: action.base } : {}),
            tags: action.tags,
            dryRun: false,
          });
          return {
            message:
              added.action === "already-registered"
                ? `${added.repository.id} is already registered.`
                : `Registered ${added.repository.id}.`,
          } satisfies Outcome;
        }
        case "set-repository": {
          const id = repository(action.handle);
          if (!id) return yield* invalidSelection();
          yield* setRepository({
            id,
            ...(action.base ? { base: action.base } : {}),
            clearBase: action.clearBase,
            addTags: action.add,
            removeTags: action.remove,
          });
          return { message: `Updated ${id} for future workspaces.` } satisfies Outcome;
        }
        case "unregister": {
          const id = repository(action.handle);
          if (!id) return yield* invalidSelection();
          yield* removeRepository(id, false);
          return { message: `Unregistered ${id}. Its storage was kept.` } satisfies Outcome;
        }
        case "create-workspace": {
          const handles = action.selection.handles;
          if (new Set(handles).size !== handles.length) return yield* invalidSelection();
          const repos: string[] = [];
          for (const selected of handles) {
            const id = repository(selected);
            if (!id) return yield* invalidSelection();
            repos.push(id);
          }
          const created = yield* createWorkspace({
            ticket: action.ticket,
            repos,
            tags: action.selection.tags,
            ...(action.type ? { type: action.type } : {}),
            ...(action.branch ? { branch: action.branch } : {}),
            ...(action.base ? { base: action.base } : {}),
            offline: action.offline,
            dryRun: false,
          });
          return {
            message: "Workspace created.",
            result: {
              kind: "workspace-created",
              ticket: created.ticket,
              branch: created.branch,
              memberCount: created.members.length,
            },
          } satisfies Outcome;
        }
        case "inspect-workspace": {
          const ticket = this.inventory.resolve(action.handle, "workspace");
          if (
            !ticket ||
            !view.workspaces.some((entry) => entry.ticket === ticket && entry.state === "recorded")
          )
            return yield* invalidSelection();
          // Read-only: admitted without the write lock, pinned to the revision before and after.
          admit();
          const status = yield* workspaceStatus(ticket);
          if ((yield* this.inventory.revision()) !== revision)
            return yield* new InvocationError({
              message: "Recorded state changed during the check. Reload and check again.",
              reason: "stale-state",
            });
          return {
            message: status.ready ? "Status check completed: ready." : "Status check completed.",
            result: {
              kind: "workspace-status",
              checkedAt: new Date().toISOString(),
              ticket: status.ticket,
              branch: status.branch,
              ready: status.ready,
              agents: status.agents,
              members: status.members.map((member) => ({
                id: member.id,
                state: member.state,
                worktree: member.worktree,
                branch: member.branch,
                expectedBranch: member.expectedBranch,
                changes: member.changes ? { ...member.changes } : null,
                blockers: member.blockers.map((blocker) => ({ ...blocker })),
              })),
            },
          } satisfies Outcome;
        }
        case "set-future-root":
          yield* setConfig("worktreesRoot", action.absolutePath);
          return { message: "Saved the root for future workspaces." } satisfies Outcome;
        case "set-instructions":
          yield* setExtraInstructions(action.text);
          return { message: "Saved guidance for future workspaces." } satisfies Outcome;
        case "clear-instructions":
          yield* setExtraInstructions("");
          return { message: "Cleared guidance for future workspaces." } satisfies Outcome;
      }
    });
  }
  async settled(id: string) {
    const record = this.ledger.get(id);
    if (!record) throw new RequestFailure(404, "operation-missing", "Unknown operation.");
    await record.done;
    return { ...record.result };
  }
  cancel(id: string) {
    const record = this.ledger.get(id);
    if (!record) throw new RequestFailure(404, "operation-missing", "Unknown operation.");
    if (record.result.state === "running" || record.result.state === "accepted") {
      record.result.state = "draining";
      record.abort.abort();
    }
    return { ...record.result };
  }
  get busy() {
    return this.active;
  }
  /** Stops admitting actions and waits for the active one. Only an explicit cancel aborts work. */
  async drain() {
    this.stopping = true;
    await Promise.all([...this.ledger.values()].map((record) => record.done));
  }
}

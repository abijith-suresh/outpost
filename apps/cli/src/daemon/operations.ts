import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ApplicationInvocation } from "../domain/context.js";
import { runDoctor } from "../domain/doctor.js";
import { asOutpostError } from "../domain/outpost-error.js";
import {
  addRepository,
  listRepositories,
  removeRepository,
  repositoryBranches,
  setRepository,
} from "../domain/repositories.js";
import { listConfig, previewGuidance, setConfig, setGuidance } from "../domain/settings.js";
import { createWorkspace } from "../domain/workspace-create.js";
import { listWorkspaces } from "../domain/workspace-list.js";
import { removeWorkspace } from "../domain/workspace-remove.js";
import { workspaceStatus } from "../domain/workspace-status.js";
import { type Data, failure, type Input, type OperationName, type Reply } from "../protocol.js";
import { home } from "../shared/runtime.js";

const text = Schema.String;
const optional = Schema.optional(text);
const strings = Schema.Array(text);
const flag = Schema.Boolean;
const empty = Schema.Record(text, Schema.Never);
const selection = {
  ticket: text,
  repos: strings,
  tags: strings,
  type: optional,
  branch: optional,
  base: optional,
};
const mutations = Semaphore.makeUnsafe(1);

type Operation<K extends OperationName> = {
  input: Schema.Codec<Input<K>>;
  mutation: boolean;
  /** Whether the paired browser may call it. */
  browser: boolean;
  handler: (
    input: Input<K>
  ) => Effect.Effect<
    Data<K>,
    { message: string },
    NodeServices.NodeServices | ApplicationInvocation
  >;
};

const operations: { [K in OperationName]: Operation<K> } = {
  create: {
    input: Schema.Struct({
      ...selection,
      offline: flag,
      dryRun: flag,
      bases: Schema.optional(Schema.Record(text, text)),
    }),
    mutation: true,
    browser: true,
    handler: createWorkspace,
  },
  status: {
    input: Schema.Struct({ ticket: text }),
    mutation: false,
    browser: true,
    handler: workspaceStatus,
  },
  list: { input: empty, mutation: false, browser: true, handler: listWorkspaces },
  remove: {
    input: Schema.Struct({
      ticket: text,
      offline: flag,
      dryRun: flag,
      force: flag,
      discard: Schema.Record(text, text),
      expect: optional,
    }),
    mutation: true,
    browser: true,
    handler: removeWorkspace,
  },
  "repo add": {
    input: Schema.Struct({
      source: text,
      id: optional,
      remote: optional,
      base: optional,
      tags: strings,
      dryRun: flag,
      offline: Schema.optional(flag),
    }),
    mutation: true,
    browser: true,
    handler: addRepository,
  },
  "repo list": {
    input: Schema.Struct({ tags: strings }),
    mutation: false,
    browser: true,
    handler: listRepositories,
  },
  "repo set": {
    input: Schema.Struct({
      id: text,
      base: Schema.optional(Schema.NullOr(text)),
      addTags: strings,
      removeTags: strings,
    }),
    mutation: true,
    browser: true,
    handler: setRepository,
  },
  "repo remove": {
    input: Schema.Struct({ id: text, dryRun: flag }),
    mutation: true,
    browser: true,
    handler: removeRepository,
  },
  "repo branches": {
    input: Schema.Union([
      Schema.Struct({ id: text }),
      Schema.Struct({ source: text, remote: optional }),
    ]),
    mutation: false,
    browser: true,
    handler: repositoryBranches,
  },
  "config list": { input: empty, mutation: false, browser: true, handler: listConfig },
  "config set": {
    input: Schema.Struct({ worktreesRoot: text }),
    mutation: true,
    browser: true,
    handler: setConfig,
  },
  "guidance preview": {
    input: Schema.Struct(selection),
    mutation: false,
    browser: true,
    handler: previewGuidance,
  },
  "guidance set": {
    input: Schema.Struct({ text }),
    mutation: true,
    browser: true,
    handler: setGuidance,
  },
  doctor: { input: empty, mutation: false, browser: true, handler: runDoctor },
};

const environment = Schema.optional(Schema.Record(text, text));

export function prepare<K extends OperationName>(name: K, body: unknown) {
  const { input, mutation, handler }: Operation<K> = operations[name];
  const request = Schema.decodeUnknownResult(Schema.Struct({ input, environment }), {
    onExcessProperty: "error",
    // Validation errors go back to the client. Never include values from the environment.
    reportInput: false,
  })(body);
  if (Result.isFailure(request)) return request;
  const work = Effect.suspend(() => handler(request.success.input));
  const program = (mutation ? mutations.withPermit(work) : work).pipe(
    Effect.provideService(ApplicationInvocation, {
      home,
      environment: request.success.environment ?? process.env,
    }),
    Effect.provide(NodeServices.layer),
    Effect.mapError(asOutpostError()),
    Effect.match({
      onFailure: ({ reason, message, action, remotes }) => ({
        ok: false as const,
        error: failure(reason, message, action, remotes ? { remotes } : undefined),
      }),
      onSuccess: (data) => ({ ok: true as const, data }),
    })
  );
  return Result.succeed(
    (signal: AbortSignal): Promise<Reply<Data<K>>> => Effect.runPromise(program, { signal })
  );
}

export function findOperation(path: string) {
  const name = path.replaceAll("/", " ") as OperationName;
  if (Object.hasOwn(operations, name)) return { name, browser: operations[name].browser };
}

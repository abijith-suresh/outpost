import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ApplicationInvocation } from "../application/context.js";
import { runDoctor } from "../application/doctor.js";
import {
  addRepository,
  listRepositories,
  removeRepository,
  repositoryBranches,
  setRepository,
} from "../application/repositories.js";
import { previewGuidance, setConfig, setGuidance, showConfig } from "../application/settings.js";
import { createWorkspace } from "../application/workspace-create.js";
import { listWorkspaces } from "../application/workspace-list.js";
import { removeWorkspace } from "../application/workspace-remove.js";
import { workspaceStatus } from "../application/workspace-status.js";
import { COMMIT_HASH } from "../names.js";
import { asOutpostError } from "../outpost-error.js";
import { type Data, failure, type Input, type OperationName, type Reply } from "../protocol.js";
import { home } from "../runtime.js";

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
const selected = Schema.makeFilter((input: Input<"guidance preview">) =>
  input.repos.length || input.tags.length ? undefined : "Select repositories or tags."
);
const mutations = Semaphore.makeUnsafe(1);

type Operation<K extends OperationName> = {
  input: Schema.Codec<Input<K>>;
  mutation: boolean;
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
    input: Schema.Struct({ ...selection, offline: flag, dryRun: flag }).check(selected),
    mutation: true,
    handler: createWorkspace,
  },
  status: { input: Schema.Struct({ ticket: text }), mutation: false, handler: workspaceStatus },
  list: { input: empty, mutation: false, handler: listWorkspaces },
  remove: {
    input: Schema.Struct({
      ticket: text,
      offline: flag,
      dryRun: flag,
      force: flag,
      discard: Schema.Record(text, text.check(Schema.isPattern(COMMIT_HASH))),
    }),
    mutation: true,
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
    }),
    mutation: true,
    handler: addRepository,
  },
  "repo list": {
    input: Schema.Struct({ tags: strings }),
    mutation: false,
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
    handler: setRepository,
  },
  "repo remove": {
    input: Schema.Struct({ id: text, dryRun: flag }),
    mutation: true,
    handler: removeRepository,
  },
  "repo branches": {
    input: Schema.Union([
      Schema.Struct({ id: text }),
      Schema.Struct({ source: text, remote: optional }),
    ]),
    mutation: false,
    handler: repositoryBranches,
  },
  "config show": { input: empty, mutation: false, handler: showConfig },
  "config set": {
    input: Schema.Struct({ worktreesRoot: text }),
    mutation: true,
    handler: setConfig,
  },
  "guidance preview": {
    input: Schema.Struct(selection).check(selected),
    mutation: false,
    handler: previewGuidance,
  },
  "guidance set": { input: Schema.Struct({ text }), mutation: true, handler: setGuidance },
  doctor: { input: empty, mutation: false, handler: runDoctor },
};

const environment = Schema.optional(Schema.Record(text, text));

function decode<K extends OperationName>(name: K, body: unknown) {
  const { input, mutation, handler }: Operation<K> = operations[name];
  const parse = Schema.decodeUnknownOption(Schema.Struct({ input, environment }), {
    onExcessProperty: "error",
  });
  const request = parse(body);
  if (request._tag === "None") return;
  const work = Effect.suspend(() => handler(request.value.input));
  const program = (mutation ? mutations.withPermit(work) : work).pipe(
    Effect.provideService(ApplicationInvocation, {
      home,
      environment: request.value.environment ?? process.env,
    }),
    Effect.provide(NodeServices.layer),
    Effect.mapError(asOutpostError()),
    Effect.match({
      onFailure: ({ reason, message, action }) => ({
        ok: false as const,
        error: failure(reason, message, action),
      }),
      onSuccess: (data) => ({ ok: true as const, data }),
    })
  );
  return (signal: AbortSignal): Promise<Reply<Data<K>>> => Effect.runPromise(program, { signal });
}

export function prepare(path: string, body: unknown) {
  const name = path.replaceAll("/", " ") as OperationName;
  if (Object.hasOwn(operations, name)) return decode(name, body);
}

import { resolve } from "node:path";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import { invocationCwd } from "./application/context.js";
import { runDoctor } from "./application/doctor.js";
import {
  addRepository,
  listRepositories,
  removeRepository,
  setRepository,
} from "./application/repositories.js";
import { previewGuidance, setConfig, setGuidance, showConfig } from "./application/settings.js";
import { createWorkspace } from "./application/workspace-create.js";
import { listWorkspaces } from "./application/workspace-list.js";
import { removeWorkspace } from "./application/workspace-remove.js";
import { workspaceStatus } from "./application/workspace-status.js";
import {
  commandTokens,
  findCommandPrefix,
  formatCommandUsageLine,
  type ParsedCommandInput,
  parseCommandInput,
} from "./command-spec.js";
import { runDocs, runSkillExport, runSkillPath, runSkillShow } from "./commands/guidance.js";
import { installSkill, removeSkill, skillStatus } from "./commands/skill.js";
import { runUpdate, updateExitCode } from "./commands/update.js";
import { domainDetails, type ErrorDetails, formatFailure, reasonDetails } from "./error-reasons.js";
import { WARM_RUNTIME_ENV } from "./manager/runtime.js";
import { asOutpostError, outpostError } from "./outpost-error.js";
import { printCommandOutput } from "./renderer.js";
import { ResultSchemas } from "./result-schemas.js";
import type { CliErrorCode, CommandOutput } from "./types.js";

type Services = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner;
type Failure = { readonly message: string };
type RouteContext = { version: string; asJson: boolean };
type Route = (
  input: ParsedCommandInput,
  context: RouteContext
) => Effect.Effect<CommandOutput, Failure, Services>;

const values = (input: ParsedCommandInput, name: string) => {
  const option = input.options[name];
  return Array.isArray(option) ? option : [];
};
const value = (input: ParsedCommandInput, name: string) => values(input, name)[0];
const flag = (input: ParsedCommandInput, name: string) => input.options[name] === true;
const arg = (input: ParsedCommandInput, name: string) => input.arguments[name]?.[0] as string;

type Data<C extends CommandOutput["command"]> = Extract<CommandOutput, { command: C }>["data"];

/** Wraps a command's result with its name. */
function command<C extends CommandOutput["command"]>(
  name: C,
  effect: Effect.Effect<Data<C>, Failure, Services>,
  exitCode?: (data: Data<C>) => 0 | 1
): Effect.Effect<CommandOutput, Failure, Services> {
  return effect.pipe(
    Effect.map(
      (data) =>
        ({
          command: name,
          data,
          ...(exitCode ? { exitCode: exitCode(data) } : {}),
        }) as CommandOutput
    ),
    Effect.mapError(asOutpostError("operation-failed"))
  );
}

function parseDiscard(values: readonly string[]): Effect.Effect<Record<string, string>, Failure> {
  const discard: Record<string, string> = Object.create(null);
  for (const value of values) {
    const separator = value.lastIndexOf("=");
    const id = value.slice(0, separator);
    if (separator <= 0 || Object.hasOwn(discard, id))
      return Effect.fail(
        outpostError(
          "invalid-arguments",
          "--discard-branch takes <repo>=<full branch tip commit>, once per repository."
        )
      );
    discard[id] = value.slice(separator + 1);
  }
  return Effect.succeed(discard);
}

const ROUTES: Record<string, Route> = {
  create: (input) =>
    command(
      "create",
      createWorkspace({
        ticket: arg(input, "ticket"),
        repos: values(input, "--repo"),
        tags: values(input, "--tag"),
        type: value(input, "--type"),
        branch: value(input, "--branch"),
        base: value(input, "--base"),
        offline: flag(input, "--offline"),
        dryRun: flag(input, "--dry-run"),
      })
    ),
  status: (input) =>
    command("status", workspaceStatus({ ticket: arg(input, "ticket") }), (data) =>
      data.ready ? 0 : 1
    ),
  list: () =>
    command(
      "list",
      listWorkspaces({}).pipe(Effect.map(Schema.decodeUnknownSync(ResultSchemas.list)))
    ),
  remove: (input) =>
    command(
      "remove",
      parseDiscard(values(input, "--discard-branch")).pipe(
        Effect.flatMap((discard) =>
          removeWorkspace({
            ticket: arg(input, "ticket"),
            dryRun: flag(input, "--dry-run"),
            force: flag(input, "--force"),
            offline: flag(input, "--offline"),
            discard,
          })
        )
      ),
      (data) => (data.status === "blocked" || data.status === "partial" ? 1 : 0)
    ),
  "repo add": (input) =>
    command(
      "repo add",
      addRepository({
        source: arg(input, "source"),
        id: value(input, "--id"),
        remote: value(input, "--remote"),
        base: value(input, "--base"),
        tags: values(input, "--tag"),
        dryRun: flag(input, "--dry-run"),
      })
    ),
  "repo list": (input) => command("repo list", listRepositories({ tags: values(input, "--tag") })),
  "repo set": (input) =>
    command(
      "repo set",
      flag(input, "--clear-base") && value(input, "--base") !== undefined
        ? Effect.fail(outpostError("invalid-arguments", "Pass either --base or --clear-base."))
        : setRepository({
            id: arg(input, "id"),
            base: flag(input, "--clear-base") ? null : value(input, "--base"),
            addTags: values(input, "--add-tag"),
            removeTags: values(input, "--remove-tag"),
          })
    ),
  "repo remove": (input) =>
    command(
      "repo remove",
      removeRepository({ id: arg(input, "id"), dryRun: flag(input, "--dry-run") })
    ),
  "config show": () => command("config show", showConfig({})),
  "config set": (input) =>
    command(
      "config set",
      arg(input, "key") === "worktreesRoot"
        ? setConfig({ worktreesRoot: arg(input, "value") }).pipe(
            Effect.map(({ worktreesRoot, trustedWorktreesRoots }) => ({
              key: "worktreesRoot",
              value: worktreesRoot,
              trustedWorktreesRoots,
            }))
          )
        : Effect.fail(
            outpostError(
              "invalid-arguments",
              `Unknown setting ${arg(input, "key")}. Supported: worktreesRoot.`
            )
          )
    ),
  "guidance preview": (input) =>
    command(
      "guidance preview",
      previewGuidance({
        ticket: arg(input, "ticket"),
        repos: values(input, "--repo"),
        tags: values(input, "--tag"),
        type: value(input, "--type"),
        branch: value(input, "--branch"),
        base: value(input, "--base"),
      })
    ),
  "guidance set": (input) =>
    command(
      "guidance set",
      Effect.gen(function* () {
        const text = yield* (yield* FileSystem.FileSystem)
          .readFileString(resolve(yield* invocationCwd, arg(input, "file")))
          .pipe(Effect.mapError(asOutpostError("invalid-arguments")));
        return { extraInstructions: text, ...(yield* setGuidance({ text })) };
      })
    ),
  "guidance clear": () =>
    command(
      "guidance clear",
      setGuidance({ text: "" }).pipe(Effect.map((data) => ({ ...data, extraInstructions: "" })))
    ),
  doctor: () => command("doctor", runDoctor({}), (data) => (data.status === "ok" ? 0 : 1)),
  docs: (input) => runDocs(input.arguments.topic?.[0]),
  "skill show": () => runSkillShow(),
  "skill path": () => runSkillPath(),
  "skill export": (input) => runSkillExport(arg(input, "directory")),
  "skill install": (_input, context) =>
    command("skill install", installSkill(context.version, { asJson: context.asJson })),
  "skill remove": (_input, context) => command("skill remove", removeSkill(context.version)),
  "skill status": (_input, context) => command("skill status", skillStatus(context.version)),
  update: (input, context) =>
    runUpdate({
      version: context.version,
      channel: value(input, "--channel"),
      check: flag(input, "--check"),
      asJson: context.asJson,
    }).pipe(
      Effect.map(
        (data) =>
          ({
            command: "update",
            data,
            exitCode: updateExitCode(data),
          }) as CommandOutput<"update">
      )
    ),
};

function printError(
  name: string | null,
  code: CliErrorCode,
  details: ErrorDetails,
  message: string,
  asJson: boolean
): Effect.Effect<number> {
  return Console.error(formatFailure(name, code, details, message, asJson)).pipe(Effect.as(1));
}

export function run(
  argv: readonly string[],
  version: string
): Effect.Effect<number, never, Services> {
  return Effect.gen(function* () {
    const asJson = argv.includes("--json");
    const tokens = commandTokens(argv);
    const spec = findCommandPrefix(tokens);
    const route = spec ? ROUTES[spec.path.join(" ")] : undefined;
    if (!spec || !route)
      return yield* printError(
        null,
        "UNKNOWN_COMMAND",
        reasonDetails("invalid-arguments"),
        `Unknown command: ${tokens.join(" ")}. Run outpost --help.`,
        asJson
      );
    const name = spec.path.join(" ");
    // Any fresh cold CLI spawned from the manager must delete
    // OUTPOST_WARM_RUNTIME from the child environment, or this guard refuses it.
    if (spec.execution === "cold" && process.env[WARM_RUNTIME_ENV] === "1")
      return yield* printError(
        name,
        spec.failure,
        reasonDetails("operation-failed"),
        `outpost ${name} must run in a fresh outpost process, not inside a warm manager/runtime process. Run outpost ${name} in a terminal instead.`,
        asJson
      );
    let input: ParsedCommandInput;
    try {
      input = parseCommandInput(spec, tokens.slice(spec.path.length));
    } catch (error) {
      return yield* printError(
        name,
        "INVALID_ARGUMENT",
        reasonDetails("invalid-arguments"),
        `${formatCommandUsageLine(spec)}\n${error instanceof Error ? error.message : String(error)}`,
        asJson
      );
    }
    return yield* route(input, { version, asJson }).pipe(
      Effect.matchEffect({
        onFailure: (error) =>
          printError(name, spec.failure, domainDetails(error), error.message, asJson),
        onSuccess: (output) =>
          printCommandOutput(output, asJson).pipe(Effect.as(output.exitCode ?? 0)),
      })
    );
  });
}

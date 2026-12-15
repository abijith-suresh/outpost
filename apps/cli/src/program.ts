import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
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
import { parseDiscard, removeWorkspace } from "./application/workspace-remove.js";
import { workspaceStatus } from "./application/workspace-status.js";
import {
  findCommandPrefix,
  formatCommandUsageLine,
  type ParsedCommandInput,
  parseCommandInput,
  requireCommand,
} from "./command-spec.js";
import { runDocs, runSkillExport, runSkillPath, runSkillShow } from "./commands/guidance.js";
import { installSkill, removeSkill, skillStatus } from "./commands/skill.js";
import { runUpdate, updateExitCode } from "./commands/update.js";
import { commandTokens } from "./early-output.js";
import { domainDetails, reasonDetails } from "./error-reasons.js";
import { asOutpostError } from "./outpost-error.js";
import { jsonErrorEnvelope, printCommandOutput } from "./renderer.js";
import type { CliErrorCode, CommandOutput } from "./types.js";

/** Set by warm manager/runtime children; cold-only commands refuse under it. */
export const WARM_RUNTIME_ENV = "OUTPOST_WARM_RUNTIME";

type Services = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner;
type Failure = { code: CliErrorCode; error: { message: string } };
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

/** Wraps a command's result with its name and the CLI error code for its failures. */
function command<C extends CommandOutput["command"]>(
  name: C,
  code: CliErrorCode,
  effect: Effect.Effect<Data<C>, { readonly message: string }, Services>,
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
    Effect.mapError((error) => ({ code, error: asOutpostError("operation-failed")(error) }))
  );
}

const ROUTES: Record<string, Route> = {
  create: (input) =>
    command(
      "create",
      "CREATE_FAILED",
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
    command("status", "STATUS_FAILED", workspaceStatus(arg(input, "ticket")), (data) =>
      data.ready ? 0 : 1
    ),
  list: () => command("list", "LIST_FAILED", listWorkspaces()),
  remove: (input) =>
    command(
      "remove",
      "REMOVE_FAILED",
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
      "REPO_ADD_FAILED",
      addRepository({
        source: arg(input, "source"),
        id: value(input, "--id"),
        remote: value(input, "--remote"),
        base: value(input, "--base"),
        tags: values(input, "--tag"),
        dryRun: flag(input, "--dry-run"),
      })
    ),
  "repo list": (input) =>
    command("repo list", "REPO_LIST_FAILED", listRepositories(values(input, "--tag"))),
  "repo set": (input) =>
    command(
      "repo set",
      "REPO_SET_FAILED",
      setRepository({
        id: arg(input, "id"),
        base: value(input, "--base"),
        clearBase: flag(input, "--clear-base"),
        addTags: values(input, "--add-tag"),
        removeTags: values(input, "--remove-tag"),
      })
    ),
  "repo remove": (input) =>
    command(
      "repo remove",
      "REPO_REMOVE_FAILED",
      removeRepository(arg(input, "id"), flag(input, "--dry-run"))
    ),
  "config show": () => command("config show", "CONFIG_FAILED", showConfig()),
  "config set": (input) =>
    command("config set", "CONFIG_FAILED", setConfig(arg(input, "key"), arg(input, "value"))),
  "guidance preview": (input) =>
    command(
      "guidance preview",
      "GUIDANCE_FAILED",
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
    command("guidance set", "GUIDANCE_FAILED", setGuidance(arg(input, "file"))),
  "guidance clear": () => command("guidance clear", "GUIDANCE_FAILED", setGuidance(undefined)),
  doctor: () =>
    command("doctor", "DOCTOR_FAILED", runDoctor(), (data) => (data.status === "ok" ? 0 : 1)),
  docs: (input) =>
    runDocs(input.arguments.topic?.[0]).pipe(
      Effect.mapError((error) => ({ code: "GUIDANCE_FAILED" as const, error }))
    ),
  "skill show": () =>
    runSkillShow().pipe(Effect.mapError((error) => ({ code: "GUIDANCE_FAILED" as const, error }))),
  "skill path": () => runSkillPath(),
  "skill export": (input) =>
    runSkillExport(arg(input, "directory")).pipe(
      Effect.mapError((error) => ({ code: "GUIDANCE_FAILED" as const, error }))
    ),
  "skill install": (_input, context) =>
    command(
      "skill install",
      "GUIDANCE_FAILED",
      installSkill(context.version, { asJson: context.asJson })
    ),
  "skill remove": (_input, context) =>
    command("skill remove", "GUIDANCE_FAILED", removeSkill(context.version)),
  "skill status": (_input, context) =>
    command("skill status", "GUIDANCE_FAILED", skillStatus(context.version)),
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
      ),
      Effect.mapError((error) => ({ code: "INVALID_ARGUMENT" as const, error }))
    ),
};

function printError(name: string | null, failure: Failure, asJson: boolean): Effect.Effect<number> {
  return Console.error(
    asJson
      ? jsonErrorEnvelope(name, {
          ...domainDetails(failure.error),
          code: failure.code,
          message: failure.error.message,
        })
      : failure.error.message
  ).pipe(Effect.as(1));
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
        {
          code: "UNKNOWN_COMMAND",
          error: {
            ...reasonDetails("invalid-arguments"),
            message: `Unknown command: ${tokens.join(" ")}. Run outpost --help.`,
          },
        },
        asJson
      );
    const name = spec.path.join(" ");
    // Any fresh cold CLI spawned from the manager must delete
    // OUTPOST_WARM_RUNTIME from the child environment, or this guard refuses it.
    if (spec.execution === "cold" && process.env[WARM_RUNTIME_ENV] === "1")
      return yield* printError(
        name,
        {
          code: name === "update" ? "INVALID_ARGUMENT" : "GUIDANCE_FAILED",
          error: {
            ...reasonDetails("operation-failed"),
            message: `outpost ${name} must run in a fresh outpost process, not inside a warm manager/runtime process. Run outpost ${name} in a terminal instead.`,
          },
        },
        asJson
      );
    let input: ParsedCommandInput;
    try {
      input = parseCommandInput(requireCommand(spec.path), tokens.slice(spec.path.length));
    } catch (error) {
      return yield* printError(
        name,
        {
          code: "INVALID_ARGUMENT",
          error: {
            ...reasonDetails("invalid-arguments"),
            message: `${formatCommandUsageLine(spec)}\n${error instanceof Error ? error.message : String(error)}`,
          },
        },
        asJson
      );
    }
    return yield* route(input, { version, asJson }).pipe(
      Effect.matchEffect({
        onFailure: (failure) => printError(name, failure, asJson),
        onSuccess: (output) =>
          printCommandOutput(output, asJson).pipe(Effect.as(output.exitCode ?? 0)),
      })
    );
  });
}

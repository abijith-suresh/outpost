import process from "node:process";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import { importRepository } from "./application/repo-import.js";
import { unregisterRepository } from "./application/repo-remove.js";
import { restoreRepository } from "./application/repo-restore.js";
import { registerRepository } from "./application/repositories.js";
import { inspectWorkspaceReadiness } from "./application/workspace-readiness.js";
import {
  findCommandPrefix,
  formatCommandUsageLine,
  type ParsedCommandInput,
  parseCommandInput,
  requireCommand,
} from "./command-spec.js";
import { runCreate } from "./commands/create.js";
import { runDoctor } from "./commands/doctor.js";
import { runDocs, runSkillExport, runSkillPath, runSkillShow } from "./commands/guidance.js";
import { runInit } from "./commands/init.js";
import { runNew } from "./commands/new.js";
import { runRepoFetch } from "./commands/repo-fetch.js";
import { runRepoList } from "./commands/repo-list.js";
import { runRepoShow } from "./commands/repo-show.js";
import {
  runConfigSet,
  runConfigShow,
  runGuidancePreview,
  runGuidanceSet,
  runRepoTag,
} from "./commands/settings.js";
import { runWorkspaceList } from "./commands/workspace-list.js";
import { runWorkspaceRemove } from "./commands/workspace-remove.js";
import { runWorkspaceShow } from "./commands/workspace-show.js";
import { commandTokens } from "./early-output.js";
import {
  domainDetails,
  ErrorDetailFields,
  type ErrorDetails,
  reasonDetails,
} from "./error-details.js";
import { jsonErrorEnvelope, printCommandOutput } from "./renderer.js";
import { DiagnosticSchema, DiagnosticTruncationSchema } from "./result-schemas.js";
import type {
  CliErrorCode,
  CliErrorDiagnostic,
  CommandOutput,
  JsonErrorEnvelope,
} from "./types.js";
import { CLI_ERROR_CODES } from "./types.js";

const cliVersionSchema = Schema.Struct({
  argv: Schema.Array(Schema.String),
  version: Schema.String,
});

export class CliError extends Schema.TaggedError<CliError>()("CliError", {
  ...ErrorDetailFields,
  message: Schema.String,
  code: Schema.Literals(CLI_ERROR_CODES),
  diagnostics: Schema.optional(Schema.Array(DiagnosticSchema)),
  diagnosticTruncation: Schema.optional(DiagnosticTruncationSchema),
}) {}

function cliError(
  code: CliErrorCode,
  message: string,
  diagnostics?: ReadonlyArray<CliErrorDiagnostic>,
  source?: unknown
): CliError {
  return new CliError({
    message,
    code,
    ...domainDetails(
      source,
      code === "INVALID_ARGUMENT" || code === "UNKNOWN_COMMAND"
        ? "invalid-arguments"
        : "invalid-state"
    ),
    ...(typeof source === "object" && source !== null && "diagnosticTruncation" in source
      ? {
          diagnosticTruncation:
            source.diagnosticTruncation as import("./types.js").DiagnosticTruncation,
        }
      : {}),
    ...(diagnostics && diagnostics.length > 0 ? { diagnostics } : {}),
  });
}

function printUnknownCommand(command: string, asJson: boolean): Effect.Effect<number> {
  if (asJson) {
    return Console.error(
      jsonErrorEnvelope(null, {
        ...reasonDetails("invalid-arguments"),
        code: "UNKNOWN_COMMAND",
        message: `Unknown command: ${command}`,
      })
    ).pipe(Effect.as(1));
  }
  return Effect.all([
    Console.error(`Unknown command: ${command}`),
    Console.error("Run `outpost --help` to see available commands."),
  ]).pipe(Effect.as(1));
}

function printError(
  command: string | null,
  error: JsonErrorEnvelope["error"],
  asJson: boolean
): Effect.Effect<number> {
  if (asJson) {
    return Console.error(
      jsonErrorEnvelope(command, {
        ...domainDetails(error),
        ...(error.diagnosticTruncation ? { diagnosticTruncation: error.diagnosticTruncation } : {}),
        code: error.code,
        message: error.message,
        ...(error.diagnostics === undefined ? {} : { diagnostics: error.diagnostics }),
      })
    ).pipe(Effect.as(1));
  }
  return Console.error(error.message).pipe(Effect.as(1));
}

type Services = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner;
type Route = (
  input: ParsedCommandInput,
  context: { tokens: readonly string[]; interactive: boolean }
) => Effect.Effect<CommandOutput, CliError, Services>;

function resolveCommandIdentity(args: ReadonlyArray<string>): string | null {
  return findCommandPrefix(commandTokens(args))?.path.join(" ") ?? null;
}

const value = (input: ParsedCommandInput, name: string) => values(input, name)[0];
const values = (input: ParsedCommandInput, name: string) => {
  const option = input.options[name];
  return Array.isArray(option) ? option : [];
};
const flag = (input: ParsedCommandInput, name: string) => input.options[name] === true;

/** Maps a command's typed failure to the CLI envelope error code for that command. */
const failsAs =
  (code: CliErrorCode) =>
  <A, E extends { message: string }, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.mapError((error) => cliError(code, error.message, undefined, error)));

/** Every command reached here was already parsed against its registry spec exactly once. */
const ROUTES: Record<string, Route> = {
  docs: (input) => runDocs(input.arguments.topic[0]).pipe(failsAs("GUIDANCE_FAILED")),
  "skill show": () => runSkillShow().pipe(failsAs("GUIDANCE_FAILED")),
  "skill path": () => runSkillPath(),
  "skill export": (input) =>
    runSkillExport(input.arguments.directory[0]).pipe(failsAs("GUIDANCE_FAILED")),
  "config show": () => runConfigShow().pipe(failsAs("CONFIG_FAILED")),
  "config set": (input) =>
    runConfigSet(input.arguments.key[0], input.arguments.value[0]).pipe(failsAs("CONFIG_FAILED")),
  "guidance set": (input) =>
    runGuidanceSet(input.arguments.file[0]).pipe(failsAs("GUIDANCE_FAILED")),
  "guidance clear": () => runGuidanceSet(undefined).pipe(failsAs("GUIDANCE_FAILED")),
  "guidance preview": (_input, { tokens }) =>
    runGuidancePreview(tokens).pipe(failsAs("GUIDANCE_FAILED")),
  "repo tag": (input) =>
    runRepoTag(input.arguments.id[0], values(input, "--add"), values(input, "--remove")).pipe(
      failsAs("REPO_TAG_FAILED")
    ),
  doctor: () => runDoctor(),
  new: (_input, { tokens, interactive }) =>
    runNew(tokens, { interactive }).pipe(failsAs("NEW_FAILED")),
  create: (_input, { tokens, interactive }) =>
    runCreate(tokens, { interactive }).pipe(failsAs("CREATE_FAILED")),
  init: () => runInit().pipe(failsAs("INIT_FAILED")),
  "repo register": (input) =>
    registerRepository({
      checkoutPath: input.arguments.path[0],
      name: value(input, "--name"),
      dryRun: flag(input, "--dry-run"),
    }).pipe(failsAs("REPO_REGISTER_FAILED")),
  "repo add": (input) =>
    importRepository(input.arguments.path[0], { remoteName: value(input, "--remote") }).pipe(
      Effect.map((data) => ({ command: "repo add" as const, data })),
      Effect.mapError((error) =>
        cliError("REPO_ADD_FAILED", error.message, error.diagnostics, error)
      )
    ),
  "repo list": (input) =>
    runRepoList(values(input, "--tag"), flag(input, "--retained")).pipe(
      failsAs("REPO_LIST_FAILED")
    ),
  "repo fetch": () => runRepoFetch().pipe(failsAs("REPO_FETCH_FAILED")),
  "repo show": (input) =>
    runRepoShow(input.arguments.id[0], flag(input, "--retained")).pipe(failsAs("REPO_SHOW_FAILED")),
  "repo remove": (input) =>
    unregisterRepository(input.arguments.id[0], flag(input, "--dry-run")).pipe(
      failsAs("REPO_REMOVE_FAILED")
    ),
  "repo restore": (input) =>
    restoreRepository(input.arguments.id[0], flag(input, "--dry-run")).pipe(
      failsAs("REPO_RESTORE_FAILED")
    ),
  "workspace show": (input) =>
    runWorkspaceShow(input.arguments.ticket[0]).pipe(failsAs("WORKSPACE_SHOW_FAILED")),
  "workspace resume": (input) =>
    inspectWorkspaceReadiness({ ticket: input.arguments.ticket[0] }).pipe(
      Effect.map((data) => ({
        command: "workspace resume" as const,
        data,
        ...(data.resumable ? {} : { exitCode: 1 as const }),
      })),
      failsAs("WORKSPACE_RESUME_FAILED")
    ),
  "workspace remove": (input, { interactive }) =>
    runWorkspaceRemove(input.arguments.ticket[0], {
      dryRun: flag(input, "--dry-run"),
      interactive,
    }).pipe(failsAs("WORKSPACE_REMOVE_FAILED")),
  "workspace list": () => runWorkspaceList().pipe(failsAs("WORKSPACE_LIST_FAILED")),
};

/** Usage failures keep the command-specific codes agents already match on. */
const USAGE_ERROR_CODES: Record<string, CliErrorCode> = {
  create: "CREATE_FAILED",
  "repo fetch": "REPO_FETCH_FAILED",
  "repo show": "REPO_SHOW_FAILED",
  "repo remove": "REPO_REMOVE_FAILED",
  "repo restore": "REPO_RESTORE_FAILED",
  "repo register": "REPO_REGISTER_FAILED",
  "workspace show": "WORKSPACE_SHOW_FAILED",
  "workspace resume": "WORKSPACE_RESUME_FAILED",
  "workspace remove": "WORKSPACE_REMOVE_FAILED",
};
/**
 * An explicit empty positional (for example an unset shell variable) passes the parser's
 * count check. These commands refuse it before any work with their established messages.
 */
const EMPTY_ARGUMENT_REFUSALS: Record<string, { message: string; details: Partial<ErrorDetails> }> =
  {
    "repo show": usage("Usage: outpost repo show <id> [--json]"),
    "repo remove": usage("Usage: outpost repo remove <id> [--json]"),
    "repo restore": usage("Usage: outpost repo restore <id> [--dry-run] [--json]"),
    "repo register": { message: "A checkout and --name are required.", details: {} },
    "workspace show": usage("Usage: outpost workspace show <ticket> [--json]"),
    "workspace remove": usage("Usage: outpost workspace remove <ticket> [--json]"),
    "workspace resume": usage("Usage: outpost workspace resume <ticket> [--json]"),
  };
function usage(message: string) {
  return { message, details: reasonDetails("invalid-arguments") };
}
/** Only these commands append the parser's detail; the rest keep a concise usage-only error. */
const DETAILED_USAGE = new Set(["create", "repo add", "new"]);

function resolveCommand(
  command: string,
  positionalArgs: ReadonlyArray<string>,
  interactive: boolean
): Effect.Effect<CommandOutput, CliError, Services> {
  const spec = requireCommand(command.split(" "));
  const route = ROUTES[command];
  if (!route)
    return Effect.fail(cliError("UNKNOWN_COMMAND", `Unknown command: ${positionalArgs.join(" ")}`));
  const tokens = positionalArgs.slice(spec.path.length);
  let input: ParsedCommandInput;
  try {
    input = parseCommandInput(spec, tokens, interactive);
  } catch (error) {
    const detailed = DETAILED_USAGE.has(command);
    const usage = formatCommandUsageLine(spec, !detailed);
    const message = detailed
      ? `${usage}\n${error instanceof Error ? error.message : String(error)}`
      : usage;
    return Effect.fail(
      cliError(
        USAGE_ERROR_CODES[command] ?? "INVALID_ARGUMENT",
        message,
        undefined,
        reasonDetails("invalid-arguments")
      )
    );
  }
  const empty = EMPTY_ARGUMENT_REFUSALS[command];
  if (empty && Object.values(input.arguments).flat().includes(""))
    return Effect.fail(
      cliError(USAGE_ERROR_CODES[command], empty.message, undefined, empty.details)
    );
  return route(input, { tokens, interactive });
}

export function run(
  argv: readonly string[],
  version: string
): Effect.Effect<
  number,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  const program = Effect.gen(function* () {
    const input = yield* Schema.decodeUnknownEffect(cliVersionSchema)({
      argv: [...argv],
      version,
    }).pipe(
      Effect.mapError((error) => cliError("INVALID_ARGUMENT", error.message, undefined, error))
    );

    const asJson = input.argv.includes("--json");
    const interactive = !asJson && process.stdin.isTTY === true && process.stdout.isTTY === true;
    const positionalArgs = commandTokens(input.argv);

    const command = resolveCommandIdentity(positionalArgs);
    if (command === null) {
      return yield* printUnknownCommand(positionalArgs.join(" "), asJson);
    }

    const output = yield* resolveCommand(command, positionalArgs, interactive).pipe(
      Effect.matchEffect({
        onFailure: (error) => printError(command, error, asJson),
        onSuccess: (commandOutput) =>
          printCommandOutput(commandOutput, asJson).pipe(Effect.as(commandOutput.exitCode ?? 0)),
      })
    );

    return output;
  });

  return program.pipe(
    Effect.catchTag("CliError", (error) => {
      const asJson = argv.includes("--json");
      return printError(resolveCommandIdentity(argv), error, asJson);
    })
  );
}

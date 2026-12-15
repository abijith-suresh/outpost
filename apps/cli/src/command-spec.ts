import type { CliErrorCode } from "./types.js";

export interface CommandOption {
  name: string;
  valueName?: string;
  description: string;
  required: boolean;
  repeatable?: boolean;
}

export interface CommandArgument {
  name: string;
  description: string;
  required: boolean;
  repeatable?: boolean;
}

export interface CommandSpec {
  path: readonly string[];
  description: string;
  arguments?: readonly CommandArgument[];
  options?: readonly CommandOption[];
  mutation: boolean;
  json: boolean;
  dryRun: boolean;
  /**
   * none: never contacts a remote. verify: reads a remote's branch list to check an explicit
   * --base, never fetches and skips the check on --dry-run. fetch: contacts remotes unless
   * --offline or --dry-run.
   */
  network: "none" | "verify" | "fetch";
  sideEffects: readonly string[];
  /**
   * "cold" commands must run in a fresh CLI process, never inside a warm
   * manager/daemon runtime. Absent means the command may run anywhere.
   */
  execution?: "cold";
  /** The JSON error code for this command's failures. */
  failure: CliErrorCode;
  /** Options of which at least one must be given. */
  requireOneOf?: readonly string[];
}

/** Version of the machine contract, independent of the npm package version. */
export const CONTRACT_VERSION = "6.4.0";

const option = (
  name: string,
  description: string,
  extra: Partial<CommandOption> = {}
): CommandOption => ({ name, description, required: false, ...extra });
const valued = (name: string, valueName: string, description: string, repeatable = false) =>
  option(name, description, { valueName, ...(repeatable ? { repeatable } : {}) });
const argument = (name: string, description: string, required = true): CommandArgument => ({
  name,
  description,
  required,
});

const DRY_RUN = option("--dry-run", "Report what would happen without network access or writes");
const SELECTION = [
  valued("--repo", "id", "Repository id", true),
  valued("--tag", "tag", "Select repositories carrying every tag, filtering --repo", true),
];
const BRANCH = [
  valued("--type", "type", "Branch prefix for <type>/<ticket> (default feat)"),
  valued("--branch", "name", "Exact name for the new branch instead of <type>/<ticket>"),
  valued(
    "--base",
    "branch",
    "Base branch for every member (default: repo setting, else remote HEAD)"
  ),
];

const base = {
  mutation: false,
  json: true,
  dryRun: false,
  network: "none",
  sideEffects: [],
} as const;
const cold = { ...base, execution: "cold", failure: "GUIDANCE_FAILED" } as const;

export const ALL_COMMANDS: readonly CommandSpec[] = [
  {
    ...base,
    path: ["create"],
    failure: "CREATE_FAILED",
    requireOneOf: ["--repo", "--tag"],
    description:
      "Create a ticket folder with one new branch and worktree per repository, from freshly fetched bases",
    arguments: [argument("ticket", "Ticket identifier, also the folder name")],
    options: [
      ...SELECTION,
      ...BRANCH,
      option("--offline", "Use cached remote-tracking bases only; fail if a base is not cached"),
      DRY_RUN,
    ],
    mutation: true,
    dryRun: true,
    network: "fetch",
    sideEffects: [
      "repository-stores",
      "remote-tracking-refs",
      "local-branches",
      "worktrees",
      "workspace-metadata",
    ],
  },
  {
    ...base,
    path: ["status"],
    failure: "STATUS_FAILED",
    description: "Report each member's path, branch, base, HEAD, changes and blockers",
    arguments: [argument("ticket", "Ticket identifier")],
  },
  {
    ...base,
    path: ["list"],
    failure: "LIST_FAILED",
    description: "List recorded workspaces without running Git",
  },
  {
    ...base,
    path: ["remove"],
    failure: "REMOVE_FAILED",
    description:
      "Remove a ticket's worktrees and folder; delete branches only when merged into a freshly fetched base or approved",
    arguments: [argument("ticket", "Ticket identifier")],
    options: [
      option(
        "--force",
        "Discard uncommitted, untracked and ignored files and a modified AGENTS.md"
      ),
      valued(
        "--discard-branch",
        "repo=commit",
        "Delete this member's unmerged branch only while it is at this exact tip",
        true
      ),
      option("--offline", "Do not fetch; keep every branch that is not explicitly discarded"),
      DRY_RUN,
    ],
    mutation: true,
    dryRun: true,
    network: "fetch",
    sideEffects: ["worktrees", "local-branches", "remote-tracking-refs", "workspace-metadata"],
  },
  {
    ...base,
    path: ["repo", "add"],
    failure: "REPO_ADD_FAILED",
    description:
      "Register a repository by remote URL, or by a local clone whose remote URL is read; never clones or fetches, and checks that a --base exists on the remote",
    arguments: [argument("source", "https, ssh or file:// URL, or an existing clone path")],
    options: [
      valued("--id", "id", "Repository id (default: lowercase name from the URL)"),
      valued("--remote", "name", "Remote to read when the clone has several"),
      valued(
        "--base",
        "branch",
        "Default base branch; must exist on the remote (default: follow the remote HEAD)"
      ),
      valued("--tag", "tag", "Tag", true),
      DRY_RUN,
    ],
    mutation: true,
    dryRun: true,
    network: "verify",
    sideEffects: ["registry"],
  },
  {
    ...base,
    path: ["repo", "list"],
    failure: "REPO_LIST_FAILED",
    description: "List registered repositories",
    options: [valued("--tag", "tag", "Only repositories carrying every tag", true)],
  },
  {
    ...base,
    path: ["repo", "set"],
    failure: "REPO_SET_FAILED",
    description: "Change a repository's default base or tags for future workspaces",
    arguments: [argument("id", "Repository id")],
    options: [
      valued("--base", "branch", "Default base branch; a new one must exist on the remote"),
      option("--clear-base", "Follow the remote HEAD again"),
      valued("--add-tag", "tag", "Tag to add", true),
      valued("--remove-tag", "tag", "Tag to remove", true),
    ],
    mutation: true,
    network: "verify",
    sideEffects: ["registry"],
  },
  {
    ...base,
    path: ["repo", "remove"],
    failure: "REPO_REMOVE_FAILED",
    description: "Unregister an unused repository; its store, branches and objects are kept",
    arguments: [argument("id", "Repository id")],
    options: [DRY_RUN],
    mutation: true,
    dryRun: true,
    sideEffects: ["registry"],
  },
  {
    ...base,
    path: ["config", "show"],
    failure: "CONFIG_FAILED",
    description: "Show configuration and state file paths",
  },
  {
    ...base,
    path: ["config", "set"],
    failure: "CONFIG_FAILED",
    description: "Set worktreesRoot for future workspaces; existing workspaces stay where they are",
    arguments: [argument("key", "worktreesRoot"), argument("value", "Absolute directory path")],
    mutation: true,
    sideEffects: ["configuration"],
  },
  {
    ...base,
    path: ["guidance", "preview"],
    failure: "GUIDANCE_FAILED",
    requireOneOf: ["--repo", "--tag"],
    description: "Render the workspace AGENTS.md a create would write, without writing",
    arguments: [argument("ticket", "Ticket identifier")],
    options: [...SELECTION, ...BRANCH],
  },
  {
    ...base,
    path: ["guidance", "set"],
    failure: "GUIDANCE_FAILED",
    description: "Read extra AGENTS.md instructions for future workspaces from a UTF-8 file",
    arguments: [argument("file", "UTF-8 file, at most 65536 bytes")],
    mutation: true,
    sideEffects: ["configuration"],
  },
  {
    ...base,
    path: ["guidance", "clear"],
    failure: "GUIDANCE_FAILED",
    description: "Clear extra instructions for future workspaces",
    mutation: true,
    sideEffects: ["configuration"],
  },
  {
    ...base,
    path: ["doctor"],
    failure: "DOCTOR_FAILED",
    description: "Report Git, state, repository store and workspace record health",
  },
  {
    ...cold,
    path: ["docs"],
    description: "Read bundled offline guidance",
    arguments: [argument("topic", "overview, commands, recovery or schemas", false)],
  },
  {
    ...cold,
    path: ["skill", "show"],
    description: "Read the bundled Outpost agent skill",
  },
  {
    ...cold,
    path: ["skill", "path"],
    description: "Locate installed skill, reference, man and schema assets",
  },
  {
    ...cold,
    path: ["skill", "export"],
    description: "Copy the skill to a new outpost folder in a directory, without overwriting",
    arguments: [argument("directory", "Parent directory for a new outpost skill folder")],
    mutation: true,
    sideEffects: ["exported-guidance"],
  },
  {
    ...cold,
    path: ["skill", "install"],
    description: "Install the bundled agent skill for the agents you pick",
    mutation: true,
    network: "fetch",
    sideEffects: ["configuration", "user-agent-skill"],
  },
  {
    ...cold,
    path: ["skill", "remove"],
    description: "Remove the installed agent skill for the agents you picked",
    mutation: true,
    network: "fetch",
    sideEffects: ["configuration", "user-agent-skill"],
  },
  {
    ...cold,
    path: ["skill", "status"],
    description: "Report whether the agent skill is installed and the stored choice",
  },
  {
    ...cold,
    path: ["update"],
    failure: "INVALID_ARGUMENT",
    description: "Update the global npm installation, stopping the manager UI first",
    options: [
      valued(
        "--channel",
        "channel",
        "Update channel (default: inferred from the installed version)"
      ),
      option("--check", "Only report the available update; change nothing"),
    ],
    mutation: true,
    network: "fetch",
    sideEffects: ["stops-loopback-manager", "global-package"],
  },
  {
    ...cold,
    path: ["describe"],
    failure: "INVALID_ARGUMENT",
    description: "Show machine-readable command specifications",
    arguments: [{ ...argument("command", "Command path to describe", false), repeatable: true }],
  },
  {
    ...cold,
    path: ["help"],
    failure: "INVALID_ARGUMENT",
    description: "Show this help output",
    arguments: [
      { ...argument("command", "Command path to show help for", false), repeatable: true },
    ],
    json: false,
  },
  {
    ...cold,
    path: ["ui"],
    failure: "INVALID_ARGUMENT",
    description:
      "Start or reconnect to the local manager UI for humans, give a one-time private link, then return",
    options: [
      valued("--port", "port", "Loopback port for a new UI (0 chooses an available port)"),
      option("--open", "Open the link in your browser instead of printing it"),
    ],
    json: false,
    sideEffects: ["on-demand-loopback-manager"],
  },
  {
    ...cold,
    path: ["ui", "stop"],
    failure: "INVALID_ARGUMENT",
    description: "Stop the local manager UI after its active action finishes",
    json: false,
    sideEffects: ["stops-loopback-manager"],
  },
];

export function findCommand(path: readonly string[]): CommandSpec | undefined {
  return ALL_COMMANDS.find(
    (spec) => spec.path.length === path.length && spec.path.every((seg, i) => seg === path[i])
  );
}

export function findCommandPrefix(path: readonly string[]): CommandSpec | undefined {
  let match: CommandSpec | undefined;
  for (const spec of ALL_COMMANDS) {
    const matches =
      spec.path.length <= path.length &&
      spec.path.every((segment, index) => segment === path[index]);
    if (matches && (!match || spec.path.length > match.path.length)) match = spec;
  }
  return match;
}

/** Command words and arguments, without the global flags. */
export function commandTokens(argv: readonly string[]): string[] {
  return argv.filter((arg) => arg !== "--json" && arg !== "--help" && arg !== "--version");
}

function formatArgumentUsage(argument: CommandArgument): string {
  if (argument.repeatable) return `[<${argument.name}> ...]`;
  return argument.required ? `<${argument.name}>` : `[<${argument.name}>]`;
}

function formatOptionUsage(option: CommandOption): string {
  const value = option.valueName ? ` <${option.valueName}>` : "";
  if (option.repeatable) return `[${option.name}${value} ...]`;
  return option.required ? `${option.name}${value}` : `[${option.name}${value}]`;
}

function formatUsageParts(spec: CommandSpec): string[] {
  return [
    ...(spec.arguments ?? []).map(formatArgumentUsage),
    ...(spec.options ?? []).map(formatOptionUsage),
    ...(spec.json ? ["[--json]"] : []),
  ];
}

export function formatCommandSummary(spec: CommandSpec): string {
  return `  ${spec.path.join(" ").padEnd(18)} ${spec.description}`;
}

export function formatHelpText(version: string): string {
  return `outpost ${version}

Usage:
  outpost <command> [options]

Commands:
${ALL_COMMANDS.map(formatCommandSummary).join("\n")}

Global options:
  --help               Show help output
  --version            Show CLI version
  --json               Use JSON output for supported commands`;
}

/** Format the single-line Usage prefix from the command registry. */
export function formatCommandUsageLine(spec: CommandSpec): string {
  const parts = formatUsageParts(spec);
  return `Usage: outpost ${spec.path.join(" ")}${parts.length ? ` ${parts.join(" ")}` : ""}`;
}

export function formatCommandDetail(spec: CommandSpec): string {
  const attrs = [`  mutation: ${spec.mutation}`, `  network: ${spec.network}`];
  if (spec.execution === "cold") attrs.push("  execution: cold");
  if (spec.json) attrs.push("  json output: yes");
  if (spec.dryRun) attrs.push("  dry-run: yes");
  const args = spec.arguments
    ? [
        "",
        "Arguments:",
        ...spec.arguments.map(
          (argument) =>
            `  <${argument.name}>  ${argument.description}${argument.required ? " (required)" : ""}${argument.repeatable ? " (repeatable)" : ""}`
        ),
      ]
    : [];
  const options = [
    ...(spec.options ?? []),
    ...(spec.json ? [option("--json", "Output as JSON")] : []),
  ];
  const optionLines =
    options.length > 0
      ? [
          "",
          "Options:",
          ...options.map(
            (opt) =>
              `  ${opt.name}${opt.valueName ? ` <${opt.valueName}>` : ""}  ${opt.description}${opt.repeatable ? " (repeatable)" : ""}`
          ),
        ]
      : [];
  return [
    `Usage:\n  ${formatCommandUsageLine(spec).slice("Usage: ".length)}`,
    "",
    spec.description,
    "",
    ...attrs,
    ...args,
    ...optionLines,
  ].join("\n");
}

export type ParsedCommandInput = {
  arguments: Readonly<Record<string, readonly string[]>>;
  options: Readonly<Record<string, readonly string[] | boolean>>;
};

/** The registry is the single source for argument shape. Semantic checks stay in handlers. */
export function parseCommandInput(
  spec: CommandSpec,
  tokens: readonly string[]
): ParsedCommandInput {
  const options: Record<string, string[] | boolean> = {};
  const positional: string[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index] as string;
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const option = spec.options?.find((candidate) => candidate.name === token);
    if (!option) throw new Error(`Unknown option: ${token}`);
    if (token in options && !option.repeatable)
      throw new Error(`${token} may only be provided once.`);
    if (option.valueName) {
      const value = tokens[++index];
      if (value === undefined || value === "" || value.startsWith("--"))
        throw new Error(`${token} requires a value.`);
      const previous = options[token];
      options[token] = [...(Array.isArray(previous) ? previous : []), value];
    } else {
      options[token] = true;
    }
  }
  const commandArguments: Record<string, string[]> = {};
  let offset = 0;
  for (const argument of spec.arguments ?? []) {
    const values = argument.repeatable
      ? positional.slice(offset)
      : positional.slice(offset, offset + 1);
    if (argument.required && (values.length === 0 || values.includes("")))
      throw new Error(`<${argument.name}> is required.`);
    commandArguments[argument.name] = values;
    offset += values.length;
  }
  if (offset < positional.length) throw new Error("Unexpected positional argument.");
  if (spec.requireOneOf && !spec.requireOneOf.some((name) => name in options))
    throw new Error(`At least one ${spec.requireOneOf.join(" or ")} is required.`);
  return { arguments: commandArguments, options };
}

/** JSON Schema of the normalized arguments/options accepted by parseCommandInput. */
export function commandInputSchema(spec: CommandSpec) {
  const stringArray = { type: "array", items: { type: "string", minLength: 1 }, minItems: 1 };
  return {
    type: "object",
    additionalProperties: false,
    required: ["arguments", "options"],
    properties: {
      arguments: {
        type: "object",
        additionalProperties: false,
        properties: Object.fromEntries(
          (spec.arguments ?? []).map((argument) => [
            argument.name,
            {
              ...stringArray,
              minItems: argument.required ? 1 : 0,
              ...(argument.repeatable ? {} : { maxItems: 1 }),
            },
          ])
        ),
        required: (spec.arguments ?? []).filter((a) => a.required).map((a) => a.name),
      },
      options: {
        type: "object",
        additionalProperties: false,
        properties: Object.fromEntries(
          (spec.options ?? []).map((option) => [
            option.name,
            option.valueName
              ? { ...stringArray, ...(option.repeatable ? {} : { maxItems: 1 }) }
              : { const: true },
          ])
        ),
        ...(spec.requireOneOf
          ? {
              anyOf: spec.requireOneOf.map((name) => ({
                properties: { [name]: {} },
                required: [name],
              })),
            }
          : {}),
      },
    },
  };
}

export function describeCommandMetadata(spec: CommandSpec) {
  return {
    path: spec.path,
    usage: spec.path.join(" "),
    description: spec.description,
    arguments: spec.arguments ?? [],
    options: spec.options ?? [],
    mutation: spec.mutation,
    json: spec.json,
    dryRun: spec.dryRun,
    network: spec.network,
    execution: (spec.execution ?? "warm") as "cold" | "warm",
    sideEffects: spec.sideEffects,
    inputSchema: commandInputSchema(spec),
  };
}

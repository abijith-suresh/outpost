import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import {
  type Changes,
  type Data,
  failure,
  type Input,
  type OperationName,
  type Selection,
} from "../protocol.js";
import { version } from "../shared/runtime.js";
import { call, control, ui } from "./connect.js";

type Option = { description: string; value?: string; repeatable?: boolean };
type Spec = {
  description: string;
  args?: string[];
  options?: Record<string, Option>;
  json?: boolean;
};
type Result = { data: unknown; text: string; ok?: boolean };
type Command = Spec & { name: string; run: (args: Args) => Promise<Result> };
type Args = {
  args: string[];
  has: (name: string) => boolean;
  value: (name: string) => string | undefined;
  all: (name: string) => string[];
};

export function invalid(message: string): never {
  throw failure("invalid-arguments", message);
}

export function parse(command: Command, tokens: string[]): Args {
  const args: string[] = [];
  const values = new Map<string, string[]>();
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token.startsWith("--")) {
      args.push(token);
      continue;
    }
    const name = token.slice(2);
    const option = command.options && Object.hasOwn(command.options, name) && command.options[name];
    if (!option) invalid(`Unknown option ${token.split("=", 1)[0]}.`);
    if (!option.repeatable && values.has(name)) invalid(`${token} may only be provided once.`);
    const items = values.get(name) ?? [];
    if (option.value) {
      const value = tokens[++i];
      if (!value || value.startsWith("--")) invalid(`${token} requires a value.`);
      items.push(value);
    }
    values.set(name, items);
  }
  if (
    command.name !== "describe" &&
    command.name !== "help" &&
    (args.length !== (command.args?.length ?? 0) || args.includes(""))
  )
    invalid(`Usage: outpost ${usage(command)}`);
  return {
    args,
    has: (name) => values.has(name),
    value: (name) => values.get(name)?.[0],
    all: (name) => values.get(name) ?? [],
  };
}

function operation<K extends OperationName>(
  name: K,
  spec: Spec,
  input: (args: Args) => Input<K>,
  render: (data: Data<K>) => string,
  success?: (data: Data<K>) => boolean
): Command {
  return {
    ...spec,
    name,
    async run(args) {
      const data = await call<Data<K>>(name.replaceAll(" ", "/"), {
        input: input(args),
        environment: process.env,
      });
      return { data, text: render(data), ok: success?.(data) };
    },
  };
}

const dryRun = { description: "Preview without fetching or writing state" };
const offline = { description: "Skip fetching and use cached bases only" };
const tag = { value: "tag", description: "Require every specified tag", repeatable: true };
const base = { value: "branch", description: "Use this base instead of the default" };
const selection = {
  repo: { value: "id", description: "Select a registered repository", repeatable: true },
  tag,
  base,
  branch: { value: "name", description: "Set the exact new branch name" },
  type: { value: "type", description: "Branch prefix for <type>/<ticket> (default feat)" },
};

function select({ args: [ticket], all, value }: Args): Selection {
  const repos = all("repo"),
    tags = all("tag");
  if (!repos.length && !tags.length) invalid("At least one --repo or --tag is required.");
  if (value("type") && value("branch")) invalid("Pass either --type or --branch.");
  return { ticket, repos, tags, type: value("type"), branch: value("branch"), base: value("base") };
}

function discard(values: string[]) {
  const tips = new Map<string, string>();
  for (const value of values) {
    const match = /^([^=]+)=([0-9a-f]{40}|[0-9a-f]{64})$/.exec(value);
    if (!match || tips.has(match[1]))
      invalid("--discard-branch takes <repo>=<full branch tip commit>, once per repository.");
    tips.set(match[1], match[2]);
  }
  return Object.fromEntries(tips);
}

function guidance(file: string) {
  try {
    const bytes = readFileSync(file);
    if (bytes.length <= 65536 && !bytes.includes(0))
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    invalid(`Cannot read ${file} as UTF-8 text.`);
  }
  invalid("Extra instructions must be UTF-8 text without NUL characters, at most 65536 bytes.");
}

function source(value: string) {
  if (
    isAbsolute(value) ||
    !/^(?:[^@/:]+@)?(?:\[[^\]]+\]|[^/:]+):.+/.test(value) ||
    value.startsWith(".")
  )
    return resolve(value);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      invalid("Invalid remote URL.");
    }
    if (url.password || (url.username && /^https?:$/.test(url.protocol)))
      invalid("Use a credential-free remote URL.");
  }
  return value;
}

function changes(counts: Changes | null) {
  if (!counts) return "unknown";
  return (
    Object.entries(counts)
      .filter(([, n]) => n)
      .map(([kind, n]) => `${n} ${kind}`)
      .join(", ") || "clean"
  );
}

function instructions(data: Data<"guidance set">) {
  return `Extra instructions for future workspaces: ${data.bytes} bytes`;
}

const commands: Command[] = [
  operation(
    "create",
    {
      description: "Create a ticket from freshly fetched bases. Select with --repo or --tag.",
      args: ["ticket"],
      options: { ...selection, offline, "dry-run": dryRun },
    },
    (a) => ({ ...select(a), dryRun: a.has("dry-run"), offline: a.has("offline") }),
    (d) =>
      [
        `${d.dryRun ? "Would create" : "Created"} ${d.ticket} at ${d.path} on ${d.branch}`,
        ...d.members.map(
          (m) =>
            `  ${m.id}: ${m.path} from origin/${m.base}${m.baseCommit ? ` (${m.baseCommit.slice(0, 12)})` : ""}${m.fetched ? ", fetched" : ""}`
        ),
      ].join("\n")
  ),
  operation(
    "status",
    { description: "Inspect member branches, changes and blockers", args: ["ticket"] },
    (a) => ({ ticket: a.args[0] }),
    (d) =>
      [
        `${d.ticket}: ${d.ready ? "ready" : "not ready"} at ${d.path} (branch ${d.branch})`,
        ...d.members.flatMap((m) => [
          `  ${m.id}: ${m.worktree}, ${m.branch ?? "no branch"} at ${m.head?.slice(0, 12) ?? "-"}, ${changes(m.changes)}, base origin/${m.base.branch} (${m.base.commit.slice(0, 12)})`,
          ...m.blockers.map((b) => `    ${b.code}: ${b.message}`),
        ]),
      ].join("\n"),
    (d) => d.ready
  ),
  operation(
    "list",
    { description: "List recorded workspaces without running Git" },
    () => ({}),
    (d) =>
      d.workspaces
        .map((w) =>
          w.state === "recorded"
            ? `${w.ticket}  ${w.branch}  ${w.members.map((m) => (m.state === "active" ? m.id : `${m.id} (${m.state})`)).join(", ")}  ${w.path}`
            : `${w.ticket}  invalid: ${w.message}`
        )
        .join("\n") || "No workspaces."
  ),
  operation(
    "remove",
    {
      description:
        "Remove worktrees. Delete branches only if merged into a freshly fetched base or explicitly approved.",
      args: ["ticket"],
      options: {
        force: {
          description:
            "Discard uncommitted, untracked and ignored files and modified guidance after approval",
        },
        "discard-branch": {
          value: "repo=commit",
          description: "Approve deletion at this exact branch tip",
          repeatable: true,
        },
        offline: { description: "Skip fetching and keep branches without explicit approval" },
        "dry-run": dryRun,
      },
    },
    (a) => ({
      ticket: a.args[0],
      force: a.has("force"),
      offline: a.has("offline"),
      dryRun: a.has("dry-run"),
      discard: discard(a.all("discard-branch")),
    }),
    (d) =>
      [
        `${d.ticket}: ${d.status} at ${d.path}`,
        ...d.blockers.map((b) => `  blocked: ${b.message}`),
        ...d.members.map(
          (m) =>
            `  ${m.id}: worktree ${m.worktree} (${changes(m.changes)}), branch ${m.branch.name} ${m.branch.outcome}${m.branch.reason ? ` (${m.branch.reason})` : ""}${m.branch.tip ? ` at ${m.branch.tip}` : ""}`
        ),
        ...d.leftovers.map((f) => `  kept: ${f}`),
      ].join("\n"),
    (d) => d.status !== "blocked" && d.status !== "partial"
  ),
  operation(
    "repo add",
    {
      description: "Register a credential-free URL or read one from a local clone",
      args: ["source"],
      options: {
        id: { value: "id", description: "Repository id (default lowercase name from URL)" },
        remote: { value: "name", description: "Remote to read from the clone" },
        base: { value: "branch", description: "Verify and save a default base on the remote" },
        tag: { ...tag, description: "Tag to assign" },
        "dry-run": dryRun,
      },
    },
    (a) => ({
      source: source(a.args[0]),
      remote: a.value("remote"),
      id: a.value("id"),
      base: a.value("base"),
      tags: a.all("tag"),
      dryRun: a.has("dry-run"),
    }),
    (d) =>
      `${d.dryRun ? "Would register" : d.action === "registered" ? "Registered" : "Already registered"} ${d.repository.id}: ${d.repository.remoteUrl}`
  ),
  operation(
    "repo list",
    { description: "List registered repositories", options: { tag } },
    (a) => ({ tags: a.all("tag") }),
    (d) =>
      d.repositories
        .map(
          (r) =>
            `${r.id}  ${r.remoteUrl}  base: ${r.baseBranch ?? "remote HEAD"}${r.tags.length ? `  tags: ${r.tags.join(", ")}` : ""}`
        )
        .join("\n") || "No repositories."
  ),
  operation(
    "repo set",
    {
      description: "Change the default base or tags for future workspaces",
      args: ["id"],
      options: {
        base: { value: "branch", description: "Verify and save a new default base" },
        "clear-base": { description: "Follow the remote HEAD again" },
        "add-tag": { ...tag, description: "Tag to add" },
        "remove-tag": { ...tag, description: "Tag to remove" },
      },
    },
    (a) => {
      if (a.has("clear-base") && a.has("base")) invalid("Pass either --base or --clear-base.");
      if (!a.has("clear-base") && !a.has("base") && !a.has("add-tag") && !a.has("remove-tag"))
        invalid("Nothing to change.");
      return {
        id: a.args[0],
        base: a.has("clear-base") ? null : a.value("base"),
        addTags: a.all("add-tag"),
        removeTags: a.all("remove-tag"),
      };
    },
    ({ repository: r }) =>
      `Updated ${r.id}: base ${r.baseBranch ?? "remote HEAD"}, tags ${r.tags.join(", ") || "none"}`
  ),
  operation(
    "repo remove",
    {
      description: "Unregister an unused repository and preserve its store",
      args: ["id"],
      options: { "dry-run": dryRun },
    },
    (a) => ({ id: a.args[0], dryRun: a.has("dry-run") }),
    (d) =>
      `${d.dryRun ? "Would unregister" : "Unregistered"} ${d.repository.id}. Store kept at ${d.repository.store.path}`
  ),
  operation(
    "config show",
    { description: "Show settings and state paths" },
    () => ({}),
    (d) =>
      `home: ${d.home}\nworktreesRoot: ${d.worktreesRoot}\ntrustedWorktreesRoots: ${d.trustedWorktreesRoots.join(", ")}\nextraInstructions: ${Buffer.byteLength(d.extraInstructions)} bytes`
  ),
  operation(
    "config set",
    { description: "Set worktreesRoot for future workspaces", args: ["key", "value"] },
    ({ args: [key, worktreesRoot] }) => {
      if (key !== "worktreesRoot" || !isAbsolute(worktreesRoot))
        invalid("Expected worktreesRoot and an absolute directory path.");
      return { worktreesRoot };
    },
    (d) => `Set worktreesRoot to ${d.worktreesRoot} for future workspaces`
  ),
  operation(
    "guidance preview",
    {
      description: "Preview workspace AGENTS.md with --repo or --tag",
      args: ["ticket"],
      options: selection,
    },
    select,
    (d) => d.content
  ),
  operation(
    "guidance set",
    {
      description: "Read future instructions from a UTF-8 file of at most 65536 bytes",
      args: ["file"],
    },
    (a) => guidance(a.args[0]),
    instructions
  ),
  {
    ...operation(
      "guidance set",
      { description: "Clear extra instructions for future workspaces" },
      () => ({ text: "" }),
      instructions
    ),
    name: "guidance clear",
  },
  operation(
    "doctor",
    { description: "Check Git, state files, stores and workspace records" },
    () => ({}),
    (d) =>
      [
        `outpost doctor: ${d.status}`,
        `home: ${d.home}`,
        `git: ${d.git ?? "not found"}`,
        ...(d.lock ? [`lock held: ${d.lock.path} ${d.lock.owner}`] : []),
        ...d.repositories.map((r) => `repository ${r.id}: ${r.state}`),
        ...d.problems.map((p) => `problem (${p.reason}): ${p.message}`),
      ].join("\n"),
    (d) => d.status === "ok"
  ),
  {
    name: "ui",
    description: "Print a single-use private link to the browser UI",
    json: false,
    options: { open: { description: "Open the link in your browser instead of printing it" } },
    async run(a) {
      return { data: null, text: await ui(a.has("open")) };
    },
  },
  {
    name: "daemon run",
    description: "Serve this home in the foreground",
    json: false,
    options: { port: { value: "port", description: "Loopback port (0 chooses a free port)" } },
    async run(a) {
      const raw = a.value("port") ?? "0";
      if (!/^\d{1,5}$/.test(raw) || Number(raw) > 65535)
        invalid("--port must be a whole number from 0 to 65535.");
      const daemon = await import(new URL("./daemon.js", import.meta.url).href);
      await daemon.run(Number(raw));
      return { data: null, text: "" };
    },
  },
  ...["status", "stop"].map((action) => ({
    name: `daemon ${action}`,
    description:
      action === "stop"
        ? "Stop after active work finishes"
        : "Check the local daemon without starting it",
    async run() {
      const data = await control(action === "stop");
      return {
        data,
        text: `Daemon ${data.status}${data.port ? ` on 127.0.0.1:${data.port}` : ""}.`,
      };
    },
  })),
  {
    name: "describe",
    description: "Show command metadata",
    args: ["command..."],
    async run({ args }) {
      const describe = ({ run: _, ...spec }: Command) => ({
        ...spec,
        json: spec.json !== false,
        usage: usage(spec),
      });
      const data = args.length
        ? describe(find(args))
        : { cliVersion: version, commands: commands.map(describe) };
      return { data, text: JSON.stringify(data, null, 2) };
    },
  },
  {
    name: "help",
    description: "Show command help",
    json: false,
    args: ["command..."],
    async run({ args }) {
      return { data: null, text: help(args.length ? find(args) : undefined) };
    },
  },
];

function usage(spec: Spec & { name: string }) {
  return [
    spec.name,
    ...(spec.args ?? []).map((arg) => (arg === "command..." ? "[command...]" : `<${arg}>`)),
    ...Object.entries(spec.options ?? {}).map(
      ([name, opt]) =>
        `[--${name}${opt.value ? ` <${opt.value}>` : ""}${opt.repeatable ? " ..." : ""}]`
    ),
    ...(spec.json === false ? [] : ["[--json]"]),
  ].join(" ");
}

export function help(command?: Command) {
  if (!command)
    return [
      `outpost ${version}\n\nUsage: outpost <command> [options]\n`,
      ...commands.map((c) => `  ${c.name.padEnd(18)} ${c.description}`),
      "\nGlobal options: --help, --version, --json",
    ].join("\n");
  return [
    `Usage: outpost ${usage(command)}\n\n${command.description}`,
    ...Object.entries(command.options ?? {}).map(
      ([name, opt]) =>
        `  --${name}${opt.value ? ` <${opt.value}>` : ""}  ${opt.description}${opt.repeatable ? " (repeatable)" : ""}`
    ),
  ].join("\n");
}

export function find(tokens: string[], prefix = false) {
  const match = commands.find(
    (c) => c.name === (prefix ? tokens.slice(0, c.name.split(" ").length) : tokens).join(" ")
  );
  return match ?? invalid("Unknown command. Run outpost --help.");
}

import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import {
  type ChangedFiles,
  type Changes,
  type Data,
  failure,
  type Input,
  type OperationName,
  type RemoveBlocker,
  type RemovedMember,
  type Selection,
} from "../protocol.js";
import { version } from "../shared/runtime.js";
import { call, control, ui } from "./connect.js";

type Group = "Workspaces" | "Repositories" | "Settings" | "Outpost";
type Option = { description: string; value?: string; repeatable?: boolean };
type Spec = {
  description: string;
  group: Group;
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

export function invalid(message: string, action?: string): never {
  throw failure("invalid-arguments", message, action);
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
    if (!option.repeatable && values.has(name)) invalid(`Pass ${token} only once.`);
    const items = values.get(name) ?? [];
    if (option.value) {
      const value = tokens[++i];
      if (!value || value.startsWith("--")) invalid(`${token} requires a value.`);
      items.push(value);
    }
    values.set(name, items);
  }
  const expected = command.args ?? [];
  if (command.name !== "describe" && command.name !== "help") {
    const help = `Usage: outpost ${usage(command)}`;
    if (args.length > expected.length)
      invalid(`Too many arguments for outpost ${command.name}.`, help);
    if (args.length < expected.length)
      invalid(
        `Missing ${expected
          .slice(args.length)
          .map((arg) => `<${arg}>`)
          .join(" ")}.`,
        help
      );
    if (args.includes("")) invalid("Arguments can't be empty.", help);
  }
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
  render: (data: Data<K>, args: Args) => string,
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
      return { data, text: render(data, args), ok: success?.(data) };
    },
  };
}

// Rendering. JSON keeps every field; text shows only what tells the reader something.

const short = (commit: string) => commit.slice(0, 12);
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const and = (items: readonly string[]) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
const DEFAULT_BRANCH = "the remote's default branch";

/** Aligns every column but the last and trims trailing space. */
function columns(rows: readonly (readonly string[])[], indent = "") {
  const widths: number[] = [];
  for (const row of rows)
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, cell.length);
    });
  return rows.map((row) =>
    `${indent}${row.map((cell, i) => (i < row.length - 1 ? cell.padEnd(widths[i]) : cell)).join("  ")}`.trimEnd()
  );
}

function changes(counts: Changes | null) {
  if (!counts) return "";
  const labels: [keyof Changes, string][] = [
    ["staged", "staged"],
    ["unstaged", "modified"],
    ["conflicted", "conflicts"],
    ["untracked", "untracked"],
    ["ignored", "ignored"],
  ];
  return labels
    .filter(([key]) => counts[key])
    .map(([key, label]) => `${counts[key]} ${label}`)
    .join(", ");
}

function files(found: ChangedFiles) {
  return and(
    [
      found.modifiedCount && plural(found.modifiedCount, "modified file"),
      found.untrackedCount && plural(found.untrackedCount, "untracked file"),
      found.ignoredCount && plural(found.ignoredCount, "ignored file"),
      found.submodules && "submodules",
    ].filter((item): item is string => Boolean(item))
  );
}

const SAFE_ARG = /^[A-Za-z0-9._/@%+=:,-]+$/;
const shellArg = (value: string) =>
  SAFE_ARG.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

function discardCommand(ticket: string, tips: readonly (readonly [string, string])[]) {
  return `  outpost remove ${shellArg(ticket)}${tips.map(([id, tip]) => ` --discard-branch ${shellArg(`${id}=${tip}`)}`).join("")}`;
}

function keptHint(ticket: string, tips: readonly (readonly [string, string])[]) {
  return tips.length
    ? [
        `After it's merged, run outpost remove ${shellArg(ticket)} again. To delete it now:`,
        discardCommand(ticket, tips),
      ]
    : [];
}

function renderStatus(d: Data<"status">) {
  const rows = d.members.map((m) => [
    m.id,
    m.state === "retained" ? "branch kept" : `from ${m.base.branch}`,
    m.commits ? plural(m.commits, "commit") : "",
    changes(m.changes),
    m.state === "pending" ? "not finished" : "",
  ]);
  const lines = [`${d.ticket}  ${d.branch}  ${d.path}`];
  columns(rows, "  ").forEach((line, i) => {
    lines.push(line);
    for (const blocker of d.members[i].blockers)
      if (blocker.code !== "worktree-removed") lines.push(`    ${blocker.message}`);
  });
  if (d.agents === "modified") lines.push("AGENTS.md was edited.");
  const kept = d.members.flatMap((m) =>
    m.state === "retained" && m.branchTip ? [[m.id, m.branchTip] as const] : []
  );
  return [...lines, ...keptHint(d.ticket, kept)].join("\n");
}

function branchReason(branch: RemovedMember["branch"]) {
  switch (branch.reason) {
    case "merged":
      return "merged";
    case "approved":
      return "deleted as approved";
    case "not-merged":
      return `not merged into ${branch.base}`;
    case "offline":
      return "not checked (--offline)";
    case "fetch-failed":
      return `couldn't fetch ${branch.base} to check it`;
    case "target-missing":
      return `${branch.base} no longer exists on the remote`;
    case "checked-out":
      return "it's checked out in another worktree";
    case "approval-stale":
      return `it's now at ${branch.tip ? short(branch.tip) : "another commit"}, not the approved commit`;
    case "pending":
      return "creating it was interrupted";
    case "symbolic-ref":
      return "it's a symbolic ref";
    default:
      return "";
  }
}

function blockerText(blocker: RemoveBlocker) {
  if (blocker.code === "dirty" && blocker.files) return files(blocker.files);
  if (blocker.code === "agents-modified") return "edited";
  return blocker.message;
}

const FORCE_CAVEAT =
  "--force deletes these files, any ignored files (.env, build output, nested repositories) and commits made only in submodules. Only with the user's approval:";

function renderRemove(d: Data<"remove">) {
  const { ticket } = d;
  if (d.status === "blocked") {
    const lines = [`Can't remove ${ticket}:`];
    lines.push(
      ...columns(
        d.blockers.map((b) => [b.member ?? "AGENTS.md", blockerText(b)]),
        "  "
      )
    );
    // Force never overrides the other blockers, so offer it only when it would work.
    if (d.blockers.every((b) => b.overridable))
      lines.push(FORCE_CAVEAT, `  outpost remove ${shellArg(ticket)} --force`);
    return lines.join("\n");
  }
  if (d.status === "preview") {
    const rows = d.members.map((m) => {
      const { name, base, outcome, merged } = m.branch;
      const branch =
        outcome === "verify-on-removal"
          ? `${name} deleted if merged into ${base}${merged === false ? " (not merged yet)" : ""}`
          : outcome === "would-delete"
            ? `${name} deleted as approved`
            : outcome === "missing"
              ? `${name} already deleted`
              : `${name} kept: ${branchReason(m.branch)}`;
      return [m.id, branch];
    });
    const unmerged = d.members.flatMap((m) =>
      m.branch.outcome === "verify-on-removal" && m.branch.merged === false && m.branch.tip
        ? [[m.id, m.branch.tip] as const]
        : []
    );
    return [
      `Would remove ${ticket} (${d.path}).`,
      ...columns(rows, "  "),
      ...(unmerged.length
        ? [
            "To also delete an unmerged branch, with the user's approval:",
            discardCommand(ticket, unmerged),
          ]
        : []),
    ].join("\n");
  }
  const lines =
    d.status === "partial"
      ? [
          `Removed part of ${ticket}:`,
          ...d.blockers.map((b) => `  ${b.message}`),
          `Run outpost status ${shellArg(ticket)} to see what's left.`,
        ]
      : [
          d.manifest === "deleted"
            ? `Removed ${ticket} (${d.path}).`
            : `Removed the worktrees of ${ticket}.`,
        ];
  for (const reason of ["merged", "approved"] as const) {
    const deleted = d.members.filter(
      (m) => m.branch.outcome === "deleted" && m.branch.reason === reason
    );
    if (deleted.length)
      lines.push(
        `Deleted ${deleted[0].branch.name} in ${and(deleted.map((m) => m.id))}: ${reason === "merged" ? "merged" : "as approved"}.`
      );
  }
  const kept = d.members.filter((m) => m.branch.outcome === "kept");
  for (const m of kept) lines.push(`Kept ${m.branch.name} in ${m.id}: ${branchReason(m.branch)}.`);
  const retry = kept.filter((m) => ["fetch-failed", "offline"].includes(m.branch.reason ?? ""));
  if (retry.some((m) => m.branch.reason === "fetch-failed"))
    lines.push(`Run outpost remove ${shellArg(ticket)} again when the remote is reachable.`);
  else if (retry.length)
    lines.push(`Run outpost remove ${shellArg(ticket)} again online to check them.`);
  lines.push(
    ...keptHint(
      ticket,
      kept.flatMap((m) =>
        m.branch.tip &&
        ["not-merged", "target-missing", "approval-stale"].includes(m.branch.reason ?? "")
          ? [[m.id, m.branch.tip] as const]
          : []
      )
    )
  );
  if (d.leftovers.length)
    lines.push(`Left in ${d.path}, which Outpost never deletes: ${d.leftovers.join(", ")}.`);
  return lines.join("\n");
}

function renderDoctor(d: Data<"doctor">) {
  const lines = columns([
    ["Outpost home", d.home],
    ["Git", d.git?.replace(/^git version /, "") ?? "not found"],
  ]);
  lines.push(
    d.problems.length ? `${plural(d.problems.length, "problem")}:` : "No problems found.",
    ...d.problems.map((p) => `  ${p.message}`)
  );
  if (d.lock) {
    let owner: { operation?: string; startedAt?: string; pid?: number; hostname?: string } = {};
    try {
      owner = JSON.parse(d.lock.owner);
    } catch {}
    lines.push(
      `An operation is running or was interrupted: ${owner.operation ?? "unknown"}, started ${owner.startedAt ?? "at an unknown time"} (pid ${owner.pid ?? "?"} on ${owner.hostname ?? "?"}).`,
      `If none is running, delete ${d.lock.path}.`
    );
  }
  return lines.join("\n");
}

const baseName = (repo: { baseBranch?: string; defaultBranch?: string }) =>
  repo.baseBranch ?? repo.defaultBranch;

// Arguments.

const dryRun = { description: "Show what would happen; fetch and change nothing" };
const tag = {
  value: "tag",
  description: "Include repositories with this tag; several tags must all match",
  repeatable: true,
};
const base = {
  value: "branch",
  description: "Base branch for every repository (default: each repository's own)",
};
const selection = {
  repo: { value: "id", description: "Repository to include", repeatable: true },
  tag,
  base,
  branch: { value: "name", description: "Exact branch name (default: <type>/<ticket>)" },
  type: { value: "type", description: "Branch prefix (default: feat)" },
};

function select({ args: [ticket], all, value }: Args): Selection {
  const repos = all("repo"),
    tags = all("tag");
  if (!repos.length && !tags.length)
    invalid(
      "At least one --repo or --tag is required.",
      "Run outpost repo list to see repositories and tags."
    );
  if (value("type") && value("branch"))
    invalid("Use --type or --branch, not both.", "Pass only one of them.");
  return { ticket, repos, tags, type: value("type"), branch: value("branch"), base: value("base") };
}

function discard(values: string[]) {
  const tips = new Map<string, string>();
  for (const value of values) {
    const match = /^([^=]+)=([0-9a-f]{40}|[0-9a-f]{64})$/.exec(value);
    if (!match || tips.has(match[1]))
      invalid(
        "--discard-branch takes <repo>=<full branch tip commit>, once per repository.",
        "Copy the command that outpost remove printed."
      );
    tips.set(match[1], match[2]);
  }
  return Object.fromEntries(tips);
}

function guidance(file: string) {
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch (error) {
    invalid(
      (error as NodeJS.ErrnoException).code === "ENOENT"
        ? `Can't read ${file}: no such file.`
        : `Can't read ${file}.`,
      "Pass the path of a text file."
    );
  }
  const limit = "Guidance must be text of at most 64 KB.";
  if (bytes.length > 65536 || bytes.includes(0))
    invalid(limit, "Shorten the guidance, then retry.");
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    invalid(`${file} isn't UTF-8 text.`, "Save it as UTF-8, then retry.");
  }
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
      invalid(
        "Invalid remote URL: it isn't a valid URL.",
        "Pass an https, ssh or file:// URL, or the path of a local clone."
      );
    }
    if (url.password || (url.username && /^https?:$/.test(url.protocol)))
      invalid(
        "The URL contains a username or password.",
        "Remove them; Git uses your credential helper or SSH keys."
      );
  }
  return value;
}

const SETTINGS = { "worktrees-root": "worktreesRoot" } as const;

function setting(key: string) {
  if (!Object.hasOwn(SETTINGS, key))
    invalid(`Unknown setting ${key}.`, "The only setting is worktrees-root.");
  return SETTINGS[key as keyof typeof SETTINGS];
}

function guidanceSummary(text: string) {
  const first = text
    .split("\n")
    .find((line) => line.trim())
    ?.trim();
  if (!first) return "none";
  const more = first.length > 60 || text.trim() !== first;
  return `${first.slice(0, 60)}${more ? "…" : ""}`;
}

const commands: Command[] = [
  operation(
    "create",
    {
      group: "Workspaces",
      description: "Create a workspace for a ticket. Select repositories with --repo or --tag",
      args: ["ticket"],
      options: {
        ...selection,
        offline: { description: "Don't fetch; start from base branches fetched earlier" },
        "dry-run": dryRun,
      },
    },
    (a) => ({ ...select(a), dryRun: a.has("dry-run"), offline: a.has("offline") }),
    (d) =>
      [
        `${d.dryRun ? "Would create" : "Created"} ${d.ticket} on ${d.branch} in ${d.path}`,
        ...columns(
          d.members.map((m) => [m.id, `from ${m.base ?? DEFAULT_BRANCH}`]),
          "  "
        ),
        ...(d.offline ? ["Bases were not fetched (--offline)."] : []),
      ].join("\n")
  ),
  operation(
    "status",
    {
      group: "Workspaces",
      description: "Show a workspace's branches and local changes",
      args: ["ticket"],
    },
    (a) => ({ ticket: a.args[0] }),
    renderStatus,
    (d) => d.ready
  ),
  operation(
    "list",
    { group: "Workspaces", description: "List workspaces" },
    () => ({}),
    (d) =>
      columns(
        d.workspaces.map((w) =>
          w.state === "recorded"
            ? [
                w.ticket,
                w.branch,
                w.members
                  .map((m) =>
                    m.state === "active"
                      ? m.id
                      : `${m.id} (${m.state === "retained" ? "branch kept" : "not finished"})`
                  )
                  .join(", "),
                w.path,
              ]
            : [w.ticket, `can't read: ${w.message} Run outpost doctor.`]
        )
      ).join("\n") || "No workspaces."
  ),
  operation(
    "remove",
    {
      group: "Workspaces",
      description:
        "Remove a workspace. Each branch is deleted only if it's merged into its base or you approve it",
      args: ["ticket"],
      options: {
        force: {
          description:
            "Delete uncommitted, untracked and ignored files and an edited AGENTS.md. Only with the user's approval",
        },
        "discard-branch": {
          value: "repo=commit",
          description: "Delete an unmerged branch, only if it's still at this exact commit",
          repeatable: true,
        },
        offline: {
          description: "Don't fetch; keep every branch not approved with --discard-branch",
        },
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
    renderRemove,
    // A branch kept because it isn't merged is the normal, safe outcome. A failed check is not.
    (d) =>
      d.status !== "blocked" &&
      d.status !== "partial" &&
      !d.members.some(
        (m) => m.branch.reason === "fetch-failed" || m.branch.reason === "target-missing"
      )
  ),
  operation(
    "repo add",
    {
      group: "Repositories",
      description: "Add a repository by URL or from a local clone",
      args: ["url-or-clone"],
      options: {
        id: { value: "id", description: "Repository ID (default: name from the URL)" },
        remote: { value: "name", description: "Which remote of the clone to use" },
        base: { value: "branch", description: "Default base branch (checked on the remote)" },
        tag: { value: "tag", description: "Tag to add", repeatable: true },
        offline: { description: "Don't check the remote" },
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
      offline: a.has("offline"),
    }),
    ({ dryRun, action, repository: r }) => {
      const details = [
        baseName(r) && `base ${baseName(r)}`,
        r.tags.length && `tags ${r.tags.join(", ")}`,
      ].filter(Boolean);
      const suffix = details.length ? ` (${details.join(", ")})` : "";
      if (!dryRun && action === "already-registered")
        return `${r.id} is already added: ${r.remoteUrl}${suffix}`;
      return `${dryRun ? "Would add" : "Added"} ${r.id}: ${r.remoteUrl}${suffix}`;
    }
  ),
  operation(
    "repo list",
    {
      group: "Repositories",
      description: "List repositories",
      options: {
        tag: {
          ...tag,
          description: "Only repositories with this tag; several tags must all match",
        },
      },
    },
    (a) => ({ tags: a.all("tag") }),
    (d, a) =>
      columns(
        d.repositories.map((r) => [
          r.id,
          baseName(r) ?? DEFAULT_BRANCH,
          r.tags.join(", "),
          r.remoteUrl,
        ])
      ).join("\n") ||
      (a.all("tag").length
        ? `No repository has ${a.all("tag").length === 1 ? "tag" : "every tag"} ${a.all("tag").join(", ")}.`
        : "No repositories.")
  ),
  operation(
    "repo set",
    {
      group: "Repositories",
      description: "Change a repository's base branch or tags",
      args: ["id"],
      options: {
        base: { value: "branch", description: "Default base branch (checked on the remote)" },
        "clear-base": { description: "Use the remote's default branch" },
        "add-tag": { value: "tag", description: "Tag to add", repeatable: true },
        "remove-tag": { value: "tag", description: "Tag to remove", repeatable: true },
      },
    },
    (a) => {
      if (a.has("clear-base") && a.has("base"))
        invalid("Use --base or --clear-base, not both.", "Pass only one of them.");
      if (!a.has("clear-base") && !a.has("base") && !a.has("add-tag") && !a.has("remove-tag"))
        invalid("Nothing to change.", "Pass --base, --clear-base, --add-tag or --remove-tag.");
      return {
        id: a.args[0],
        base: a.has("clear-base") ? null : a.value("base"),
        addTags: a.all("add-tag"),
        removeTags: a.all("remove-tag"),
      };
    },
    ({ repository: r }) =>
      `Updated ${r.id}: base ${baseName(r) ?? DEFAULT_BRANCH}, ${r.tags.length ? `tags ${r.tags.join(", ")}` : "no tags"}.`
  ),
  operation(
    "repo remove",
    {
      group: "Repositories",
      description: "Remove a repository no workspace uses. Its local copy stays on disk",
      args: ["id"],
      options: { "dry-run": dryRun },
    },
    (a) => ({ id: a.args[0], dryRun: a.has("dry-run") }),
    ({ dryRun, repository: r }) =>
      `${dryRun ? "Would remove" : "Removed"} ${r.id}.${r.store.initialized ? ` Its local copy ${dryRun ? "would stay" : "stays"} at ${r.store.path}.` : ""}`
  ),
  operation(
    "config list",
    { group: "Settings", description: "Show settings" },
    () => ({}),
    (d) =>
      columns([
        ["worktrees-root", d.worktreesRoot],
        ["guidance", guidanceSummary(d.guidance)],
      ]).join("\n")
  ),
  {
    name: "config get",
    group: "Settings",
    description: "Print one setting",
    args: ["key"],
    async run({ args: [key] }) {
      const field = setting(key);
      const data = await call<Data<"config list">>("config/list", {
        input: {},
        environment: process.env,
      });
      return { data: { key, value: data[field] }, text: data[field] };
    },
  },
  operation(
    "config set",
    {
      group: "Settings",
      description: "Change a setting. worktrees-root is the folder new workspaces go in",
      args: ["key", "value"],
    },
    ({ args: [key, value] }) => {
      setting(key);
      if (!isAbsolute(value))
        invalid(
          "The worktrees folder must be a full path, like /home/you/worktrees.",
          "Pass an absolute path."
        );
      return { worktreesRoot: value };
    },
    (d) => `Worktrees folder set to ${d.worktreesRoot}.`
  ),
  operation(
    "guidance preview",
    {
      group: "Settings",
      description: "Show the AGENTS.md a new workspace would get",
      args: ["ticket"],
      options: selection,
    },
    select,
    (d) => d.content
  ),
  operation(
    "guidance set",
    {
      group: "Settings",
      description: "Set guidance for new workspaces' AGENTS.md from a text file",
      args: ["file"],
    },
    (a) => guidance(a.args[0]),
    () => "Saved guidance."
  ),
  {
    ...operation(
      "guidance set",
      { group: "Settings", description: "Clear guidance" },
      () => ({ text: "" }),
      () => "Cleared guidance."
    ),
    name: "guidance clear",
  },
  operation(
    "doctor",
    {
      group: "Outpost",
      description: "Check Git, settings, repositories and workspaces for problems",
    },
    () => ({}),
    renderDoctor,
    (d) => d.status === "ok"
  ),
  {
    name: "ui",
    group: "Outpost",
    description: "Open the manager in your browser",
    json: false,
    options: { print: { description: "Print the private link instead of opening it" } },
    async run(a) {
      return { data: null, text: await ui(a.has("print")) };
    },
  },
  {
    name: "daemon run",
    group: "Outpost",
    description: "Run Outpost in the foreground, for CI and sandboxes",
    json: false,
    options: { port: { value: "port", description: "Port on 127.0.0.1 (default: any free port)" } },
    async run(a) {
      const raw = a.value("port") ?? "0";
      if (!/^\d{1,5}$/.test(raw) || Number(raw) > 65535)
        invalid("--port must be a whole number from 0 to 65535.");
      const daemon = await import(new URL("./daemon.js", import.meta.url).href);
      await daemon.run(Number(raw));
      return { data: null, text: "" };
    },
  },
  {
    name: "daemon status",
    group: "Outpost",
    description: "Show whether Outpost is running",
    async run() {
      const { wasRunning: _, ...data } = await control(false);
      const text =
        data.status === "running"
          ? `Outpost is running on 127.0.0.1:${data.port}.`
          : data.status === "stopping"
            ? "Outpost is stopping."
            : "Outpost is not running.";
      return { data, text };
    },
  },
  {
    name: "daemon stop",
    group: "Outpost",
    description: "Stop Outpost after running work finishes",
    async run() {
      const { wasRunning, ...data } = await control(true);
      const text = !wasRunning
        ? "Outpost was not running."
        : data.status === "stopped"
          ? "Stopped Outpost."
          : "Outpost is still finishing its work and will stop after it.";
      return { data, text };
    },
  },
  {
    name: "describe",
    group: "Outpost",
    description: "Print the command list as JSON, for agents",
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
    group: "Outpost",
    description: "Show help for a command",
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
  if (!command) {
    const groups = [...new Set(commands.map((c) => c.group))];
    const width = Math.max(...commands.map((c) => c.name.length));
    return [
      `outpost ${version}`,
      "",
      "Usage: outpost <command> [options]",
      ...groups.flatMap((group) => [
        "",
        group,
        ...commands
          .filter((c) => c.group === group)
          .map((c) => `  ${c.name.padEnd(width)}  ${c.description}`),
      ]),
      "",
      "Options: --help, --version. Commands that show [--json] can print JSON.",
    ].join("\n");
  }
  const options = Object.entries(command.options ?? {}).map(([name, opt]) => [
    `--${name}${opt.value ? ` <${opt.value}>` : ""}`,
    `${opt.description}${opt.repeatable ? " (repeatable)" : ""}`,
  ]);
  return [
    `Usage: outpost ${usage(command)}`,
    "",
    command.description,
    ...(options.length ? ["", ...columns(options, "  ")] : []),
  ].join("\n");
}

const GROUPS = new Set(
  commands
    .map((c) => c.name.split(" "))
    .filter((w) => w.length > 1)
    .map((w) => w[0])
);

export function find(tokens: string[], prefix = false) {
  const match = commands.find(
    (c) => c.name === (prefix ? tokens.slice(0, c.name.split(" ").length) : tokens).join(" ")
  );
  return (
    match ??
    invalid(
      `Unknown command: ${tokens.slice(0, GROUPS.has(tokens[0]) ? 2 : 1).join(" ")}.`,
      "Run outpost help to list commands."
    )
  );
}

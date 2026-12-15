import * as Schema from "effect/Schema";
import { ERROR_REASONS } from "./error-reasons.js";

const strings = Schema.Array(Schema.String);
const nullableString = Schema.NullOr(Schema.String);

const RepositorySchema = Schema.Struct({
  id: Schema.String,
  remoteUrl: Schema.String,
  baseBranch: Schema.optional(Schema.String),
  tags: strings,
  addedAt: Schema.String,
  store: Schema.Struct({ path: Schema.String, initialized: Schema.Boolean }),
});

const ChangesSchema = Schema.Struct({
  staged: Schema.Natural,
  unstaged: Schema.Natural,
  untracked: Schema.Natural,
  conflicted: Schema.Natural,
  ignored: Schema.Natural,
});
const MemberStateSchema = Schema.Literals(["pending", "active", "retained"]);

const StatusMemberSchema = Schema.Struct({
  id: Schema.String,
  state: MemberStateSchema,
  path: Schema.String,
  store: Schema.String,
  worktree: Schema.Literals(["present", "missing", "foreign", "unknown", "none"]),
  locked: Schema.Boolean,
  expectedBranch: Schema.String,
  branch: nullableString,
  head: nullableString,
  branchTip: nullableString,
  base: Schema.Struct({ branch: Schema.String, commit: Schema.String }),
  changes: Schema.NullOr(ChangesSchema),
  blockers: Schema.Array(
    Schema.Struct({
      code: Schema.Literals([
        "unconfirmed",
        "missing",
        "foreign",
        "unknown",
        "detached",
        "wrong-branch",
        "worktree-removed",
        "untrusted",
      ]),
      message: Schema.String,
    })
  ),
});

const RemoveSchema = Schema.Struct({
  ticket: Schema.String,
  path: Schema.String,
  dryRun: Schema.Boolean,
  status: Schema.Literals(["preview", "blocked", "removed", "partial"]),
  blockers: Schema.Array(
    Schema.Struct({
      member: nullableString,
      code: Schema.Literals([
        "dirty",
        "agents-modified",
        "foreign",
        "locked",
        "unknown",
        "unconfirmed",
        "detached",
        "wrong-branch",
        "untrusted",
        "changed",
      ]),
      message: Schema.String,
    })
  ),
  members: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      path: Schema.String,
      store: Schema.String,
      worktree: Schema.Literals(["removed", "would-remove", "absent", "kept"]),
      changes: Schema.NullOr(ChangesSchema),
      branch: Schema.Struct({
        name: Schema.String,
        tip: nullableString,
        base: Schema.String,
        outcome: Schema.Literals([
          "deleted",
          "would-delete",
          "verify-on-removal",
          "kept",
          "missing",
        ]),
        reason: Schema.optional(
          Schema.Literals([
            "merged",
            "approved",
            "not-merged",
            "offline",
            "fetch-failed",
            "target-missing",
            "checked-out",
            "approval-stale",
            "pending",
            "symbolic-ref",
          ])
        ),
      }),
    })
  ),
  agents: Schema.Literals(["missing", "generated", "modified"]),
  leftovers: strings,
  manifest: Schema.Literals(["deleted", "kept"]),
});

const Problem = Schema.Struct({ reason: Schema.String, message: Schema.String });

const SkillPreferenceShape = Schema.Struct({
  choice: Schema.Literals(["installed", "declined"]),
  version: Schema.String,
  at: Schema.String,
  agents: Schema.optional(strings),
});
const SkillStatusShape = Schema.Struct({
  installed: Schema.Boolean,
  installedVersion: nullableString,
  cliVersion: Schema.String,
  choice: Schema.NullOr(Schema.Literals(["installed", "declined"])),
  agents: strings,
  matchesBundled: Schema.Boolean,
  preference: Schema.NullOr(SkillPreferenceShape),
});

export const ResultSchemas = {
  create: Schema.Struct({
    ticket: Schema.String,
    path: Schema.String,
    branch: Schema.String,
    dryRun: Schema.Boolean,
    offline: Schema.Boolean,
    members: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        path: Schema.String,
        branch: Schema.String,
        base: Schema.String,
        baseCommit: nullableString,
        fetched: Schema.Boolean,
      })
    ),
  }),
  status: Schema.Struct({
    ticket: Schema.String,
    path: Schema.String,
    branch: Schema.String,
    createdAt: Schema.String,
    ready: Schema.Boolean,
    agents: Schema.Literals(["missing", "generated", "modified"]),
    members: Schema.Array(StatusMemberSchema),
  }),
  list: Schema.Struct({
    workspaces: Schema.Array(
      Schema.Union([
        Schema.Struct({
          ticket: Schema.String,
          state: Schema.Literal("recorded"),
          path: Schema.String,
          branch: Schema.String,
          createdAt: Schema.String,
          members: Schema.Array(Schema.Struct({ id: Schema.String, state: MemberStateSchema })),
        }),
        Schema.Struct({
          ticket: Schema.String,
          state: Schema.Literal("invalid"),
          reason: Schema.String,
          message: Schema.String,
        }),
      ])
    ),
  }),
  remove: RemoveSchema,
  "repo add": Schema.Struct({
    action: Schema.Literals(["registered", "already-registered"]),
    dryRun: Schema.Boolean,
    source: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("url") }),
      Schema.Struct({ kind: Schema.Literal("clone"), remote: Schema.String }),
    ]),
    repository: RepositorySchema,
  }),
  "repo list": Schema.Struct({ repositories: Schema.Array(RepositorySchema) }),
  "repo set": Schema.Struct({ repository: RepositorySchema }),
  "repo remove": Schema.Struct({ repository: RepositorySchema, dryRun: Schema.Boolean }),
  "config show": Schema.Struct({
    version: Schema.Number,
    worktreesRoot: Schema.String,
    trustedWorktreesRoots: strings,
    extraInstructions: Schema.String,
    home: Schema.String,
    initialized: Schema.Boolean,
    configFile: Schema.String,
    registryFile: Schema.String,
  }),
  "config set": Schema.Struct({
    key: Schema.String,
    value: Schema.String,
    trustedWorktreesRoots: strings,
  }),
  "guidance preview": Schema.Struct({
    ticket: Schema.String,
    branch: Schema.String,
    content: Schema.String,
  }),
  "guidance set": Schema.Struct({ extraInstructions: Schema.String, bytes: Schema.Natural }),
  "guidance clear": Schema.Struct({ extraInstructions: Schema.String, bytes: Schema.Natural }),
  doctor: Schema.Struct({
    status: Schema.Literals(["ok", "degraded", "unsupported", "error"]),
    home: Schema.String,
    configFile: Schema.String,
    registryFile: Schema.String,
    initialized: Schema.Boolean,
    git: nullableString,
    lock: Schema.NullOr(Schema.Struct({ path: Schema.String, owner: Schema.String })),
    worktreesRoot: Schema.optional(Schema.String),
    problems: Schema.Array(Problem),
    repositories: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        store: Schema.String,
        state: Schema.Literals(["ready", "absent", "invalid"]),
        message: Schema.optional(Schema.String),
      })
    ),
    workspaces: Schema.Array(
      Schema.Struct({ ticket: Schema.String, reason: Schema.String, message: Schema.String })
    ),
  }),
  docs: Schema.Struct({
    topic: Schema.String,
    path: Schema.String,
    format: Schema.Literals(["markdown", "json"]),
    content: Schema.String,
  }),
  "skill show": Schema.Struct({ path: Schema.String, content: Schema.String }),
  "skill path": Schema.Struct({
    skillPath: Schema.String,
    skillDirectory: Schema.String,
    referencesPath: Schema.String,
    manPath: Schema.String,
    schemasPath: Schema.String,
  }),
  "skill export": Schema.Struct({
    directory: Schema.String,
    skillPath: Schema.String,
    files: strings,
  }),
  "skill install": SkillStatusShape,
  "skill remove": SkillStatusShape,
  "skill status": SkillStatusShape,
  update: Schema.Struct({
    channel: Schema.Literals(["dev", "stable"]),
    from: Schema.String,
    to: nullableString,
    check: Schema.Boolean,
    updateAvailable: Schema.Boolean,
    installMethod: Schema.Literals(["global-npm", "unsupported", "unknown"]),
    updated: Schema.Boolean,
    skillRefreshed: Schema.Boolean,
    managerStopped: Schema.Boolean,
    reportedVersion: nullableString,
    code: Schema.optional(
      Schema.Literals([
        "no-stable-release",
        "downgrade",
        "unsupported-install",
        "update-check-failed",
        "install-failed",
        "verify-failed",
        "skill-refresh-failed",
        "manager-stop-failed",
      ])
    ),
  }),
} as const;

/** Commands whose unhealthy, blocked or partial results are data with exit status 1. */
export const PARTIAL_RESULT_COMMANDS = ["status", "remove", "doctor", "update"] as const;

export type ResultData = { [K in keyof typeof ResultSchemas]: (typeof ResultSchemas)[K]["Type"] };

export const ErrorReasonSchema = Schema.Literals(ERROR_REASONS);

# Workspace operations

See the [generated command reference](skills/outpost/references/commands.md) or use
`outpost describe <command> --json` for the installed input and output schemas.

## How it works

- **Registration** stores the repository id, a credential-free remote URL, an
  optional default base and tags. It never clones or fetches, and a clone path
  is only read once to find its remote. Id and URL collisions are refused.
  A new or changed default base is saved only after the remote's branch list
  shows it; an unreachable remote and a missing branch are reported apart and
  leave the record unchanged. Tag edits, clearing the base and dry runs never
  contact the remote.
- **Stores.** The first create makes a bare store at `$OUTPOST_HOME/repos/<id>.git`,
  shared by every ticket. Outpost fetches only the base branch it needs into
  `refs/remotes/origin/<base>`, without tags. It never pushes.
- **Bases.** `--base` overrides the repository's default base, which overrides
  the remote's default branch. Every online create fetches first. A failed fetch
  is an error, never a silent fallback; `--offline` uses cached bases only and
  fails when one is missing. Dry runs never fetch or write.
- **Branches.** New branches are `feat/<ticket>` by default and do not track
  their base. An existing branch or ticket is refused, never reset or adopted.
- **Removal** refuses uncommitted, untracked or ignored files and an edited
  `AGENTS.md` unless `--force` is passed. A detached or switched checkout, a
  locked, foreign or unconfirmed worktree, or a store whose remote no longer
  matches the ticket always blocks every member; everything is checked again
  after fetching and before each removal. A branch is deleted only if its exact tip is in the
  base fetched during that removal, or if `--discard-branch` approves that exact
  tip; otherwise it is kept in the store and recorded until handled. The folder
  is removed with `rmdir`, never recursively.
- **Interruption.** Create records intent first and rolls back only the
  worktrees and branches it created and can still verify are untouched. One
  home lock serializes mutations; a hard kill can leave the lock and
  unconfirmed members for manual inspection, never automatic adoption.

## State

```
$OUTPOST_HOME (default ~/.outpost)
  config.json         # version 4: worktreesRoot, extra instructions
  repos.json          # version 5: registered repositories
  repos/<id>.git      # bare stores
  workspaces/<ticket>.json  # version 9 ticket records
  worktrees/<ticket>/ # default worktreesRoot
```

Earlier formats are refused with `unsupported-state` and left untouched. To start
over, point `OUTPOST_HOME` at a new directory and register repositories again.
`OUTPOST_GIT_TIMEOUT_MS` changes the 120-second Git timeout.

## JSON output

`--json` prints one envelope:

- Success: `{ "ok": true, "command", "data", "exitCode": 0 }` on stdout.
- Not-ready `status`, blocked or partial `remove`, unhealthy `doctor`:
  `{ "ok": false, "command", "data", "exitCode": 1 }` on stdout.
- Error: `{ "ok": false, "command", "error": { "code", "reason", "retryable", "action", "message" }, "exitCode": 1 }` on stderr.

`reason` is the stable contract; see
[recovery](skills/outpost/references/recovery.md). Outpost never prompts.

## Windows

Outpost passes `-c core.longpaths=true` to Git and checks canonical path budgets
before creating stores or worktrees. Git directories must fit 220 UTF-8 bytes,
working directories 258 UTF-16 units and worktree administrative directories
243. A refusal names the path, count and budget; choose a shorter
`OUTPOST_HOME` or `worktreesRoot`. See
[the path-budget derivation](../../CONTRIBUTING.md#windows-git-path-budgets).

## Agent skill and manager

`outpost skill show` prints the bundled agent skill, and `outpost skill export <dir>`
copies it. `outpost ui` starts a loopback-only browser UI for
adding and editing repositories, creating and checking workspaces and changing
settings, or reconnects to the running one, then returns. It prints a private
link that pairs once within 5 minutes; `outpost ui --open` opens it in your
browser instead of printing it. Each home runs at most one shared background
process for both the UI and CLI commands, recorded in `<home>/.ui`. Once a home
exists, ordinary CLI commands auto-spawn or reuse that process (with cold
in-process fallback and `OUTPOST_NO_DAEMON=1` to force cold). It stops on
`outpost ui stop`, on the UI's Stop button, or after 30 minutes without an action.
Stopping lets an active action finish. Removal stays in the CLI.

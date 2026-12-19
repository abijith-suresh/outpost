# Workspace operations

See the [generated command reference](skills/outpost/references/commands.md) or use
`outpost describe <command> --json` for arguments, options and usage.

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
  worktrees and branches it created and can still verify are untouched. The daemon
  queues mutations and a lock protects each home across processes. A hard kill
  can leave a lock or unconfirmed members for manual inspection.

## State

```
$OUTPOST_HOME (default ~/.outpost)
  .daemon/            # private daemon.json and diagnostic daemon.log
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

With `--json`, each command writes one object. Check both the exit status and the output stream.

| Result | Stream | Exit | Fields |
| --- | --- | --- | --- |
| Success | stdout | 0 | `ok: true`, `command`, `data` |
| Unready workspace, blocked or partial removal, unhealthy doctor | stdout | 1 | `ok: false`, `command`, `data` |
| Error | stderr | 1 | `ok: false`, `command`, `error` |

The error includes `reason`, `message`, `retryable` and `action`. Use `reason`
to decide [how to recover](skills/outpost/references/recovery.md). Outpost never prompts.

## Windows

Outpost passes `-c core.longpaths=true` to Git and checks canonical path budgets
before creating stores or worktrees. Git directories must fit 220 UTF-8 bytes,
working directories 258 UTF-16 units and worktree administrative directories
243. A refusal names the path, count and budget; choose a shorter
`OUTPOST_HOME` or `worktreesRoot`. See
[the path-budget derivation](../../CONTRIBUTING.md#windows-git-path-budgets).

## Daemon and manager

Each home uses one loopback daemon for both CLI operations and the manager.
Commands start it on demand. Help, version and `describe` work locally.
Use `outpost daemon status` to check it without starting one, or
`outpost daemon run [--port <port>]` to run it in the foreground.

`outpost ui` prints a private link that works once within five minutes.
`outpost ui --open` opens the link in your browser instead. The manager can
register repositories, create and inspect workspaces, and change settings.
Removal stays in the CLI.

`outpost daemon stop` and the manager's Stop button let active operations
finish. The daemon also stops after 30 idle minutes. A CLI from another build
waits for the old daemon to drain before starting its replacement.

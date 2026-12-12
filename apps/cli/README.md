# outpost

Create a ticket folder holding one new Git branch and worktree per repository.
Outpost wraps system Git for coding agents: an agent hears "Create TCK-1234 for
pricing-service and user-service", runs one command, and the user opens the folder.

## Install

Until `1.0.0` is published to `latest`, install `@dev`:

```bash
npm install -g @abijith-suresh/outpost@dev
```

On Windows PowerShell, use `npm.cmd` and `outpost.cmd` if execution policy blocks `.ps1` shims.

**Requirements:** Node.js >= 24.19.0 and Git >= 2.31 on PATH.

## Quick start

```bash
outpost repo add git@github.com:acme/pricing-service.git
outpost repo add ~/code/user-service        # reads the clone's remote URL
outpost create TCK-1234 --repo pricing-service --repo user-service
outpost status TCK-1234
outpost remove TCK-1234 --dry-run
outpost remove TCK-1234
```

`create` fetches the latest base of every repository, then makes
`<worktreesRoot>/TCK-1234/` with `pricing-service/` and `user-service/` worktrees
on branch `feat/TCK-1234`, plus an `AGENTS.md` describing the layout.

## Commands

| Command | Purpose |
| --- | --- |
| `create <ticket> --repo <id>... [--tag <tag>...]` | New ticket folder. `--type fix`, `--branch <name>`, `--base <branch>`, `--offline`, `--dry-run`. |
| `status <ticket>` | Per-member paths, expected and actual branch, base, HEAD, change counts and blockers. |
| `list` | Recorded tickets, without running Git. |
| `remove <ticket>` | Remove worktrees and the folder. `--dry-run`, `--force`, `--discard-branch <repo>=<tip>`, `--offline`. |
| `repo add <url-or-clone-path>` | Register a repository. `--id`, `--remote`, `--base`, `--tag`, `--dry-run`. |
| `repo list`, `repo set <id>`, `repo remove <id>` | Inspect, change defaults and tags, or unregister. |
| `config show`, `config set worktreesRoot <path>` | Settings for future workspaces. |
| `guidance preview|set|clear` | Extra instructions for future workspace `AGENTS.md` files. |
| `doctor` | Git, lock, state, store and record health. |
| `docs`, `skill show|path|export`, `describe`, `help` | Offline guidance and the machine contract. |
| `manage [--port <port>] [--open]` | Foreground local browser manager for humans. |

Use `outpost help <command>` for syntax and `outpost describe <command> --json`
for input and output JSON schemas.

## How it works

- **Registration** stores the repository id, a credential-free remote URL, an
  optional default base and tags. It never clones or fetches, and a clone path
  is only read once to find its remote. Id and URL collisions are refused.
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
copies it. `outpost manage` starts a foreground, loopback-only browser UI for
adding and editing repositories, creating and checking workspaces and changing
settings. Removal stays in the CLI. Ordinary commands never start a daemon.

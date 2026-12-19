# Command reference

Generated from the command registry with `npm run docs:generate`.

Use `--json` where shown. Errors include a stable `reason`, a message, `retryable` and a suggested action.

## create

`outpost create <ticket> [--repo <id> ...] [--tag <tag> ...] [--base <branch>] [--branch <name>] [--type <type>] [--offline] [--dry-run] [--json]`

Create a ticket from freshly fetched bases. Select with --repo or --tag.

- `--repo` Select a registered repository (repeatable)
- `--tag` Require every specified tag (repeatable)
- `--base` Use this base instead of the default
- `--branch` Set the exact new branch name
- `--type` Branch prefix for <type>/<ticket> (default feat)
- `--offline` Skip fetching and use cached bases only
- `--dry-run` Preview without fetching or writing state

## status

`outpost status <ticket> [--json]`

Inspect member branches, changes and blockers

## list

`outpost list [--json]`

List recorded workspaces without running Git

## remove

`outpost remove <ticket> [--force] [--discard-branch <repo=commit> ...] [--offline] [--dry-run] [--json]`

Remove worktrees. Delete branches only if merged into a freshly fetched base or explicitly approved.

- `--force` Discard uncommitted, untracked and ignored files and modified guidance after approval
- `--discard-branch` Approve deletion at this exact branch tip (repeatable)
- `--offline` Skip fetching and keep branches without explicit approval
- `--dry-run` Preview without fetching or writing state

## repo add

`outpost repo add <source> [--id <id>] [--remote <name>] [--base <branch>] [--tag <tag> ...] [--dry-run] [--json]`

Register a credential-free URL or read one from a local clone

- `--id` Repository id (default lowercase name from URL)
- `--remote` Remote to read from the clone
- `--base` Verify and save a default base on the remote
- `--tag` Tag to assign (repeatable)
- `--dry-run` Preview without fetching or writing state

## repo list

`outpost repo list [--tag <tag> ...] [--json]`

List registered repositories

- `--tag` Require every specified tag (repeatable)

## repo set

`outpost repo set <id> [--base <branch>] [--clear-base] [--add-tag <tag> ...] [--remove-tag <tag> ...] [--json]`

Change the default base or tags for future workspaces

- `--base` Verify and save a new default base
- `--clear-base` Follow the remote HEAD again
- `--add-tag` Tag to add (repeatable)
- `--remove-tag` Tag to remove (repeatable)

## repo remove

`outpost repo remove <id> [--dry-run] [--json]`

Unregister an unused repository and preserve its store

- `--dry-run` Preview without fetching or writing state

## config show

`outpost config show [--json]`

Show settings and state paths

## config set

`outpost config set <key> <value> [--json]`

Set worktreesRoot for future workspaces

## guidance preview

`outpost guidance preview <ticket> [--repo <id> ...] [--tag <tag> ...] [--base <branch>] [--branch <name>] [--type <type>] [--json]`

Preview workspace AGENTS.md with --repo or --tag

- `--repo` Select a registered repository (repeatable)
- `--tag` Require every specified tag (repeatable)
- `--base` Use this base instead of the default
- `--branch` Set the exact new branch name
- `--type` Branch prefix for <type>/<ticket> (default feat)

## guidance set

`outpost guidance set <file> [--json]`

Read future instructions from a UTF-8 file of at most 65536 bytes

## guidance clear

`outpost guidance clear [--json]`

Clear extra instructions for future workspaces

## doctor

`outpost doctor [--json]`

Check Git, state files, stores and workspace records

## ui

`outpost ui [--open]`

Print a one-time private link to the local manager

- `--open` Open the link in your browser instead of printing it

## daemon run

`outpost daemon run [--port <port>]`

Serve this home in the foreground

- `--port` Loopback port (0 chooses a free port)

## daemon status

`outpost daemon status [--json]`

Check the local daemon without starting it

## daemon stop

`outpost daemon stop [--json]`

Stop after active work finishes

## describe

`outpost describe [command...] [--json]`

Show command metadata

## help

`outpost help [command...]`

Show command help

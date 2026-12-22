# Command reference

Generated from the command registry with `npm run docs:generate`.

Use `--json` where shown. Errors include a stable `reason`, a message, `retryable` and a suggested action.

## create

`outpost create <ticket> [--repo <id> ...] [--tag <tag> ...] [--base <branch>] [--branch <name>] [--type <type>] [--offline] [--dry-run] [--json]`

Create a workspace for a ticket. Select repositories with --repo or --tag

- `--repo` Repository to include (repeatable)
- `--tag` Include repositories with this tag; several tags must all match (repeatable)
- `--base` Base branch for every repository (default: each repository's own)
- `--branch` Exact branch name (default: <type>/<ticket>)
- `--type` Branch prefix (default: feat)
- `--offline` Don't fetch; start from base branches fetched earlier
- `--dry-run` Show what would happen; fetch and change nothing

## status

`outpost status <ticket> [--json]`

Show a workspace's branches and local changes

## list

`outpost list [--json]`

List workspaces

## remove

`outpost remove <ticket> [--force] [--discard-branch <repo=commit> ...] [--offline] [--dry-run] [--json]`

Remove a workspace. Each branch is deleted only if it's merged into its base or you approve it

- `--force` Delete uncommitted, untracked and ignored files and an edited AGENTS.md. Only with the user's approval
- `--discard-branch` Delete an unmerged branch, only if it's still at this exact commit (repeatable)
- `--offline` Don't fetch; keep every branch not approved with --discard-branch
- `--dry-run` Show what would happen; fetch and change nothing

## repo add

`outpost repo add <url-or-clone> [--id <id>] [--remote <name>] [--base <branch>] [--tag <tag> ...] [--offline] [--dry-run] [--json]`

Add a repository by URL or from a local clone

- `--id` Repository ID (default: name from the URL)
- `--remote` Which remote of the clone to use
- `--base` Default base branch (checked on the remote)
- `--tag` Tag to add (repeatable)
- `--offline` Don't check the remote
- `--dry-run` Show what would happen; fetch and change nothing

## repo list

`outpost repo list [--tag <tag> ...] [--json]`

List repositories

- `--tag` Only repositories with this tag; several tags must all match (repeatable)

## repo set

`outpost repo set <id> [--base <branch>] [--clear-base] [--add-tag <tag> ...] [--remove-tag <tag> ...] [--json]`

Change a repository's base branch or tags

- `--base` Default base branch (checked on the remote)
- `--clear-base` Use the remote's default branch
- `--add-tag` Tag to add (repeatable)
- `--remove-tag` Tag to remove (repeatable)

## repo remove

`outpost repo remove <id> [--dry-run] [--json]`

Remove a repository no workspace uses. Its local copy stays on disk

- `--dry-run` Show what would happen; fetch and change nothing

## config list

`outpost config list [--json]`

Show settings

## config get

`outpost config get <key> [--json]`

Print one setting

## config set

`outpost config set <key> <value> [--json]`

Change a setting. worktrees-root is the folder new workspaces go in

## guidance preview

`outpost guidance preview <ticket> [--repo <id> ...] [--tag <tag> ...] [--base <branch>] [--branch <name>] [--type <type>] [--json]`

Show the AGENTS.md a new workspace would get

- `--repo` Repository to include (repeatable)
- `--tag` Include repositories with this tag; several tags must all match (repeatable)
- `--base` Base branch for every repository (default: each repository's own)
- `--branch` Exact branch name (default: <type>/<ticket>)
- `--type` Branch prefix (default: feat)

## guidance set

`outpost guidance set <file> [--json]`

Set guidance for new workspaces' AGENTS.md from a text file

## guidance clear

`outpost guidance clear [--json]`

Clear guidance

## doctor

`outpost doctor [--json]`

Check Git, settings, repositories and workspaces for problems

## ui

`outpost ui [--print]`

Open the manager in your browser

- `--print` Print the private link instead of opening it

## daemon run

`outpost daemon run [--port <port>]`

Run Outpost in the foreground, for CI and sandboxes

- `--port` Port on 127.0.0.1 (default: any free port)

## daemon status

`outpost daemon status [--json]`

Show whether Outpost is running

## daemon stop

`outpost daemon stop [--json]`

Stop Outpost after running work finishes

## describe

`outpost describe [command...] [--json]`

Print the command list as JSON, for agents

## help

`outpost help [command...]`

Show help for a command

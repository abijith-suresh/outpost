# Workspace operations

[Commands](skills/outpost/references/commands.md) · [Background process and sandbox permissions](../../README.md#background-process) · [Recovery](skills/outpost/references/recovery.md)

## Add once

Use `outpost repo add` with a credential-free remote URL or a local clone path.
Outpost reads the clone's remote once. Adding checks that the remote answers
and saves the name of its default branch, without cloning or fetching.
`--offline` skips the check. Setting a new default base checks the remote
branch list before saving. Clearing the base, editing tags alone and dry runs
need no network.

The first create makes a local copy (a bare Git repository) shared across
workspaces. `outpost repo remove` removes an unused repository from Outpost and
keeps its local copy, branches and objects. Add the same id and URL again to
reuse it.

## Create and resume

`outpost create` chooses each base from `--base`, the repository's base or
the remote's default branch, in that order. It fetches the base before creating
a new branch (default `feat/<ticket>`) without an upstream. A fetch failure
stops creation. Only `--offline` uses bases fetched earlier. Existing branches
are never adopted or reset.

`outpost list` reads workspace records. `outpost status <ticket>` checks the
actual worktrees and counts commits since the starting commit. Neither fetches.
Status also shows what would stop removal, such as a locked worktree or an
edited `AGENTS.md`.

## Remove

Check first with `outpost remove <ticket> --dry-run`. Dry runs never fetch or
change workspace data. Removal checks every member again after fetching.
Uncommitted, untracked or ignored files and an edited `AGENTS.md` require
approval and `--force`. Ownership checks still apply. Outpost only removes an
empty workspace folder. It reports files left behind.

A branch stays recorded unless its exact tip is in the base fetched during
removal or the user approves that tip with `--discard-branch`. For each branch
kept only because it isn't merged, removal prints the exact command to delete it. Keeping an unmerged branch exits 0; a
failed fetch or a missing base exits 1. See
[kept branches](skills/outpost/references/recovery.md#kept-branches).

The manager's Remove runs the same checks and fetch. Remove anyway is the
approval that `--force` gives, and ticking a kept branch approves deleting that
exact tip. If Outpost detects a change to the workspace after the manager shows its
plan, removal stops and the plan is shown again. It compares changed and
untracked files and `AGENTS.md`, but only counts ignored files. Locked, foreign and unconfirmed worktrees
are refused in both. So is a worktree on Windows while a terminal or another
program is working in one of its folders.

## Storage

`outpost config list` shows the worktrees folder and guidance. `outpost doctor`
shows the Outpost home. Settings and guidance apply to future workspaces.

```text
$OUTPOST_HOME/
  .daemon/                  private runtime files
  config.json               settings
  repos.json                repositories
  repos/<id>.git            local copy
  workspaces/<ticket>.json  workspace record
  worktrees/<ticket>/       default workspace folder
```

For `unsupported-state`, preserve the old home and finish its workspaces with
Git or the release that created them. Set `OUTPOST_HOME` to a fresh directory
and add repositories again. Outpost never migrates records.

On Windows, keep `OUTPOST_HOME` inside your user profile so other users can't
read it, and choose short paths. Outpost checks literal and canonical paths
before creation. Git directories must fit 220 UTF-8 bytes, working directories
258 UTF-16 code units and worktree administrative directories 243 units.

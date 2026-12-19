# Workspace operations

[Commands](skills/outpost/references/commands.md) · [Local daemon and sandbox permissions](../../README.md#local-daemon) · [Recovery](skills/outpost/references/recovery.md)

## Register once

Use `outpost repo add` with a credential-free remote URL or a local clone path.
Outpost reads the clone's remote once. Registration never clones or fetches.
Setting a new default base checks the remote branch list before saving.
Clearing the base, editing tags alone and previewing changes need no network.

The first create initializes a bare Git store shared across tickets.
`outpost repo remove` unregisters an unused repository and preserves its store,
branches and objects. Register the same id and URL to use it again.

## Create and resume

`outpost create` chooses each base from `--base`, the repository setting or
remote HEAD, in that order. It fetches the base before creating a new branch
(default `feat/<ticket>`) without an upstream. A fetch failure stops creation.
Only `--offline` uses cached bases. Existing branches are never adopted or reset.

`outpost list` reads ticket records. `outpost status <ticket>` checks the actual
worktrees. Neither fetches. For the browser view, `outpost ui` prints a private
link valid once within five minutes. Keep it out of logs and chat.
On a computer shared with other users, open that link yourself. With `--open`
they could briefly see it in the process list.

## Remove

Preview with `outpost remove <ticket> --dry-run`. Dry runs never fetch or
change workspace data. Removal checks every member again after fetching.
Uncommitted, untracked or ignored files and edited guidance require approval
and `--force`. Ownership checks still apply. Outpost only removes an empty
ticket folder. It reports files left behind.

A branch stays recorded unless its exact tip is in the base fetched during
removal or the user approves that tip with `--discard-branch`. See
[kept branches](skills/outpost/references/recovery.md#kept-branches).

## Storage

`outpost config show` prints the current paths. Settings and extra instructions
apply to future workspaces.

```text
$OUTPOST_HOME/
  .daemon/                  private runtime files
  config.json               settings
  repos.json                repository registry
  repos/<id>.git            shared store
  workspaces/<ticket>.json  ticket record
  worktrees/<ticket>/       default ticket folder
```

For `unsupported-state`, preserve the old home and finish its tickets with
Git or the release that created them. Set `OUTPOST_HOME` to a fresh directory
and register repositories again. Outpost never migrates records.

On Windows, keep `OUTPOST_HOME` inside your user profile so other users can't
read it, and choose short paths. Outpost checks literal and canonical paths
before creation. Git directories must fit 220 UTF-8 bytes, working directories
258 UTF-16 code units and worktree administrative directories 243 units.

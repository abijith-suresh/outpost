---
name: outpost
description: Create, inspect and remove multi-repository Git workspaces for tickets with Outpost. Use for requests like "Create TCK-1234 for pricing-service and user-service" and for managing Outpost repositories, settings and the manager.
---

# Outpost

Use the CLI for workspace operations. It never prompts or pushes. Resolve
ambiguity and get consent yourself. Keep the same `OUTPOST_HOME` throughout
(default `~/.outpost`). The CLI needs loopback access to `127.0.0.1`. If the
sandbox blocks it, request permission before continuing.

Use `--json` wherever the [command reference](references/commands.md) allows it.
`outpost describe <command> --json` gives the installed syntax.

- Exit 0 returns `ok: true`, `command` and `data` on stdout.
- Exit 1 with `ok: false` and `data` on stdout means status isn't ready,
  removal is blocked or partial or couldn't check a branch, or doctor found
  problems.
- Errors exit 1 with `ok: false`, `command` and `error` on stderr. Read
  `reason`, `message`, `retryable` and `action` inside `error`. Follow
  [recovery](references/recovery.md) before retrying any change.

## Create or resume a workspace

1. Run `outpost list --json`. If TCK-1234 has a workspace, run
   `outpost status TCK-1234 --json`. Compare repositories and branches with
   the request. Report mismatches, invalid records or blockers. Never recreate it.
2. For a new workspace, resolve names with `outpost repo list --json`. Ask about
   ambiguous names or missing sources. Add only the intended repositories
   with `outpost repo add <source> --json`. Use a credential-free URL or a clone
   path. A clone supplies its remote URL once. Use `--id` to override the name.
   Adding checks the remote once. Use `--offline` only when the user accepts
   adding it unchecked.
3. Dry-run the exact selection and check repositories, paths, branch and bases.

   ```sh
   outpost create TCK-1234 --repo pricing-service --repo user-service --dry-run --json
   ```

4. If the plan matches, repeat without `--dry-run`. A dry run never fetches.
   After a failure or cancellation, [inspect the workspace](references/recovery.md#interrupted-creation)
   before doing anything else.
5. Check `outpost status TCK-1234 --json`. Report `data.path` and each member's
   path and branch. Check `data.members[].changes`, `data.members[].commits`
   and `data.agents` even when `data.ready` is true. Work inside the member
   worktrees. Leave the generated `AGENTS.md` alone.

The default branch is `feat/TCK-1234`. Use `--type fix` or an exact new
`--branch <name>`. Each `--tag` narrows the selection. To keep membership
fixed, pass the resolved ids with `--repo`.

`--base` overrides each repository's base for one workspace. A repository
without a base uses the remote's default branch. Online creation always
fetches. Only use `--offline` when the user accepts bases fetched earlier.
Never fall back to it after a failed fetch without asking.

## Remove a workspace

1. Run `outpost remove TCK-1234 --dry-run --json`. Read `data.blockers`.
2. For `dirty`, `missing` or `agents-modified`, show what would be lost across **all**
   members. Include ignored files such as `.env`, nested Git
   repositories, submodule commits that were never pushed and edits to `AGENTS.md`.
   Offer to preserve the work. Add `--force` only after explicit approval
   to discard it. Right before a forced removal, run the dry run again; if
   anything differs from what the user approved, ask again. Stop for [other blockers](references/recovery.md#blocked-removal).
3. Run `outpost remove TCK-1234 --json` with only the approved flags.
   Report `data.status`, `data.leftovers` and each kept branch, even on success.

`--force` never authorizes branch deletion. By default only tips contained
in a base fetched during this removal can be deleted. A branch kept because
it isn't merged is a normal outcome and exits 0. `--offline` skips that check
and keeps unapproved branches. To discard a [kept branch](references/recovery.md#kept-branches),
show its name, repository and full tip. Get separate approval for that exact
tip before passing `--discard-branch <repo>=<tip>`. Never reuse approval
for a moved tip. Remote branches are never deleted.

## Repositories, settings and manager

Use `outpost repo set` for default bases and tags. `outpost repo remove`
removes an unused repository from Outpost and keeps its local copy. Use
`outpost config list`, `config get worktrees-root` and
`config set worktrees-root <path>` for the worktrees folder, and
`outpost guidance set <file>`, `guidance clear` and `guidance preview` for
text added to each new workspace's `AGENTS.md`.
Settings and guidance apply to future workspaces only; existing ones keep
theirs. See [commands](references/commands.md).

The user can also add repositories and create, check and remove workspaces
in the manager. Never print, capture or share its private link, and never
run `outpost ui --print`. When asked to open the manager, run
`outpost ui > /dev/null` (PowerShell: `outpost ui > $null`) so the link can
never reach your output, even in a pseudo-terminal. On success, tell the user the manager is open in their browser. If it exits
1, tell the user to run `outpost ui` in their own terminal. A paired
browser stays signed in until Outpost stops. When asked to stop the
manager, run `outpost daemon stop`.

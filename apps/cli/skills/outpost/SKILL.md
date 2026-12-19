---
name: outpost
description: Create, inspect and remove multi-repository Git ticket workspaces with Outpost. Use for requests like "Create TCK-1234 for pricing-service and user-service" and for managing Outpost repositories and settings.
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
  removal is blocked or partial, or doctor found problems.
- Errors exit 1 with `ok: false`, `command` and `error` on stderr. Read
  `reason`, `message`, `retryable` and `action` inside `error`. Follow
  [recovery](references/recovery.md) before retrying any change.

## Create or resume

1. Run `outpost list --json`. If TCK-1234 exists, run
   `outpost status TCK-1234 --json`. Compare members and branches with the
   request. Report mismatches, invalid records or blockers. Never recreate it.
2. For a new ticket, resolve names with `outpost repo list --json`. Ask about
   ambiguous names or missing sources. Register only the intended repositories
   with `outpost repo add <source> --json`. Use a credential-free URL or a clone
   path. A clone supplies its remote URL once. Use `--id` to override the name.
3. Preview the exact selection and check members, paths, branch and bases.

   ```sh
   outpost create TCK-1234 --repo pricing-service --repo user-service --dry-run --json
   ```

4. If the plan matches, repeat without `--dry-run`. A preview never fetches.
   After a failure or cancellation, [inspect the ticket](references/recovery.md#interrupted-creation)
   before doing anything else.
5. Check `outpost status TCK-1234 --json`. Report `data.path` and each member's
   path and branch. Check `data.members[].changes` even when `data.ready` is true.
   Work inside the member worktrees. Leave the generated `AGENTS.md` alone.

The default ticket branch is `feat/TCK-1234`. Use `--type fix` or an exact new
`--branch <name>`. Each `--tag` narrows the selection. To keep membership
fixed, pass the resolved ids with `--repo`.

`--base` overrides the repository default for one ticket. Otherwise a repository
without a configured base follows remote HEAD. Online creation always fetches.
Only use `--offline` when the user accepts cached bases. Never fall back to it
after a failed fetch without asking.

## Remove a ticket

1. Run `outpost remove TCK-1234 --dry-run --json`. Read `data.blockers`.
2. For `dirty`, `missing` or `agents-modified`, show what would be lost across **all**
   members. Include ignored files such as `.env`, nested Git
   repositories, submodule commits that were never pushed and edits to `AGENTS.md`.
   Offer to preserve the work. Add `--force` only after explicit approval
   to discard it. If the work changes, ask again. Stop for [other blockers](references/recovery.md#blocked-removal).
3. Run `outpost remove TCK-1234 --json` with only the approved flags.
   Report `data.status`, `data.leftovers` and each kept branch, even on success.

`--force` never authorizes branch deletion. By default only tips contained
in a base fetched during this removal can be deleted. `--offline` skips
that check and keeps unapproved branches. To discard a [kept branch](references/recovery.md#kept-branches),
show its name, repository and full tip. Get separate approval for that exact
tip before passing `--discard-branch <repo>=<tip>`. Never reuse approval
for a moved tip. Remote branches are never deleted.

## Settings and browser

Use `outpost repo set` for default bases and tags. `outpost repo remove`
unregisters an unused repository and keeps its store. Root and guidance
changes apply to future tickets. See [commands](references/commands.md).

When asked for the manager, run `outpost ui --open`. If opening fails, have
the user run `outpost ui` in their terminal. Never print, capture or share a
pairing link. Use `outpost daemon stop` when asked to stop the shared daemon.

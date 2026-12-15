---
name: outpost
description: Create, inspect and remove multi-repository Git ticket workspaces with the Outpost CLI, for requests like "Create TCK-1234 for pricing-service and user-service". Use when operating Outpost, not for application code changes inside a worktree.
---

# Outpost

Outpost turns a ticket into one folder holding a new branch and Git worktree per
repository. It wraps system Git, owns one bare store per repository and never
pushes. Always pass `--json`. Outpost never prompts; this skill is where you
interpret the request, ask the user and get consent.

`outpost describe <command> --json` gives the installed contract with input and
output schemas. Read [commands](references/commands.md) for syntax and
[recovery](references/recovery.md) when something fails or is blocked.
`OUTPOST_HOME` selects the state home, otherwise `~/.outpost`.

## Install, check or update

- Ask the user before running `outpost update` or `outpost skill remove`.
- `outpost skill status --json` reports `installed` (the canonical copy
  landed), `installedVersion`, `cliVersion`, `choice`, `agents`,
  `matchesBundled` and the stored `preference`. If the skill is missing and
  the user wants agents to know this CLI, run `outpost skill install --json`:
  it installs the bundled skill matching the installed CLI version for the
  agents you pick (the Skills CLI's own picker in a terminal, or the agents
  from an earlier choice). `outpost skill remove --json` removes it and
  records the choice as declined.
- `outpost update --check --json` reports `from`, `to`, `channel`,
  `updateAvailable` and `installMethod` without changing anything, for any
  install method. `outpost update --json` updates a global npm installation
  only: it stops the manager UI first, installs the exact target, verifies
  the new binary, and refreshes the agent skill when the stored choice is
  installed. The channel is inferred from the installed version (`-dev.`
  means `dev`, otherwise `stable`); `--channel dev|stable` switches it.
- An update refusal is data with exit 1 and a `code` (`--check` still exits
  0 for a refusal, unless the lookup itself failed): `no-stable-release`
  (placeholder target), `downgrade` (older target on the inferred channel;
  pass `--channel` explicitly to switch), or `unsupported-install` (not a
  global npm install; run the printed
  `npm install -g @abijith-suresh/outpost@<version>` instead). See
  [recovery](references/recovery.md).
- The first-run skill prompt is skipped for agents: it appears only after a
  successful command in a human terminal, never for agent or script runs.
  Use the commands above instead.

## Create a ticket workspace

For "Create TCK-1234 for pricing-service and user-service":

1. Run `outpost list --json` first. If the ticket exists, inspect it with
   `outpost status TCK-1234 --json`. Compare the members with the request.
   Report any mismatch or blocker before working. Never recreate the ticket.
2. For a new ticket, resolve each name with `outpost repo list --json`. Ask
   about ambiguous names. Register missing repositories only with a known
   remote or clone path the user intends to use.
3. Preview with
   `outpost create TCK-1234 --repo pricing-service --repo user-service --dry-run --json`.
   Check the selected members, paths and branch. A preview cannot confirm
   network access. If the plan matches the request, repeat without `--dry-run`.
4. Check `outpost status TCK-1234 --json` after creation. Give the user the
   ticket folder from the create result's `data.path` and each member's path
   and branch. If the command fails, inspect the ticket before any retry.

Options:

- `--type fix` names the branch `fix/TCK-1234`. `--branch <name>` uses an exact
  new branch name. An existing branch is an error; Outpost never resets or adopts one.
- `--base <branch>` overrides the base for this ticket. Otherwise each repository
  uses its configured base, or the remote's default branch.
- `--tag <tag>` selects repositories carrying every tag, and narrows `--repo` if both are given.
- `--dry-run` reports the plan without network access or writes.
- `--offline` starts from bases cached by an earlier create. Use it only when the
  user accepts a possibly stale base. A failed fetch is an error; never retry
  with `--offline` on your own.

New branches do not track their base. Work inside the member worktrees listed in
`data.members[].path`; the ticket folder itself is not a repository.

## Register repositories

- `outpost repo add <url> --json` registers an https, ssh or file URL. Credentials
  in URLs are rejected.
- `outpost repo add <path-to-clone> --json` reads the clone's remote URL. If the
  clone has several remotes, ask which one and pass `--remote <name>`. The clone
  is not used afterwards.
- The id defaults to the last URL segment; pass `--id` to choose another. A
  different repository already using the id or URL is refused, never overwritten.
- `--base <branch>` and `--tag <tag>` set defaults. Change them later with
  `outpost repo set <id> --base <branch> | --clear-base | --add-tag <t> | --remove-tag <t> --json`.
- A new or changed default `--base` must exist on the remote: Outpost reads the
  remote's branch list once before saving. `base-missing` means the branch does
  not exist; `fetch-failed` means the remote could not be reached. Either way
  nothing was saved. Tag changes, `--clear-base` and `--dry-run` never contact
  the remote.
- A repository can default to one branch, such as `develop`, while the remote
  HEAD stays on another, such as `master`. Use `create --base master` for a
  one-off ticket, such as a hotfix, instead of changing the default.

Registration never clones or fetches. The first create sets up the store and fetches the base.

## Resume or inspect

`outpost status TCK-1234 --json` reports, per member, the path, expected and
actual branch, base, HEAD, branch tip and counts of staged, unstaged, untracked,
conflicted and ignored files. `ready: false` comes with member-specific
`blockers`, each with a message saying what to do. Status never fetches or
changes files. `outpost list --json` lists recorded tickets without running Git.

## Remove a ticket

1. Preview: `outpost remove TCK-1234 --dry-run --json`. It never fetches.
2. If `status` is `blocked`, show the user what each blocker reports. For `dirty`
   or `agents-modified`, ask whether to discard that work. Say that ignored files
   such as `.env` are deleted too. Only after a clear yes, add `--force`.
3. Run `outpost remove TCK-1234 --json` (with `--force` if approved).

Branches: Outpost fetches each base and deletes a ticket branch only when its
exact tip is already in that freshly fetched base. Otherwise the branch is kept
and the member stays recorded as retained. The reason can be not merged,
squash-merged or rebased, offline or fetch failure. `--force` never deletes
branches. To discard a kept branch, show the user its name and tip, and on a
clear yes pass `--discard-branch <repo>=<tip>` for that member. A tip that moved
since approval is kept. Remote branches are never deleted.

`--offline` skips fetching and keeps every unapproved branch. These always block,
even with `--force`, and nothing is removed from any member: a detached HEAD or
another branch checked out, a locked or foreign worktree, an unconfirmed member,
and a repository whose store or registration no longer matches the ticket's
remote (`untrusted`). Ask the user to check out the ticket branch or keep their
work on a branch first. Outpost checks every member again after fetching and
before each removal, and never deletes a ticket folder recursively.

## Results

Success is `ok: true` and exit 0. A not-ready `status`, a blocked or partial
`remove`, an unhealthy `doctor` and a refused or failed `update` return
`ok: false`, `data` and exit 1 on
stdout. Errors go to stderr with `reason`, `retryable` and `action`; follow the
action. `retryable` never authorizes deleting a lock or repeating a mutation
blindly. A dry run is a snapshot; execution checks everything again.

## Other commands

- `outpost repo remove <id> --json` unregisters a repository no ticket uses. Its
  store, branches and objects stay on disk. Registering the same URL again under
  the same id reuses the store; a different URL is refused.
- `outpost config set worktreesRoot <absolute-path> --json` moves future tickets.
  Existing tickets stay where they are.
- `outpost guidance set <file> --json` adds instructions to future AGENTS.md
  files; `guidance preview` renders one without writing.
- `outpost doctor --json` checks Git, the lock, the stores and the recorded tickets.
- `outpost docs`, `outpost skill path --json`, `outpost skill show --json` and
  `outpost skill export <dir> --json` give offline access to this guidance.
  `outpost skill install|remove|status --json` manages the user-wide installed
  copy described under "Install, check or update".

Do not edit the generated workspace `AGENTS.md`. Agents use the CLI. Once a home
exists, ordinary CLI commands share an on-demand per-home background process with
`outpost ui` (bypass with `OUTPOST_NO_DAEMON=1`). When the user asks for the
browser view of repositories, tickets and settings, run `outpost ui --open`: it
opens their browser without printing the private link and returns. If no browser
opens, ask the user to run `outpost ui` in their own terminal. Never run plain
`outpost ui` yourself, because it prints a single-use pairing link. `outpost ui stop`
stops the shared background process after any active action finishes. `outpost manage`
was replaced by `outpost ui`.

# Outpost agent brief

A local Git workspace CLI for coding agents.

## The Project

Outpost is an agent-first local wrapper for system Git. A user asks an agent to "Create TCK-1234 for pricing-service and user-service"; the agent uses the bundled skill to run one noninteractive command that creates a ticket folder with one new branch and worktree per repository, and the user opens that folder. Agents also check status and remove tickets. Outpost preserves state it cannot prove it owns. Humans start a local manager UI explicitly with `outpost ui`.

## Non-negotiables

- Prove ownership and check every member before mutating a workspace. Refuse to delete, overwrite or adopt unverified state.
- Managed repositories only. Registration persists a credential-free remote URL, an id and settings; it never clones, fetches or depends on the source clone afterwards.
- Every online create fetches the selected base first and never falls back silently. `--offline` uses cached bases only. Dry runs never fetch or mutate state. Outpost never pushes or deletes remote branches.
- New branches never reset, adopt or track an existing branch.
- Removal refuses uncommitted, untracked and ignored files and modified guidance unless the agent passes `--force` after the user approves. `--force` never overrides locked, foreign or unconfirmed worktrees, never deletes a folder recursively and never authorizes branch deletion.
- Delete a ticket branch only when its exact tip is contained in a base fetched during that removal, or when the user approves that exact tip. Otherwise keep it and keep its record.
- Outpost never prompts. The skill handles natural language, discovery and consent.
- Unregistering a repository preserves its storage, branches and objects.
- Settings apply to future workspaces. Existing roots, membership and guidance stay in place.
- Version persisted state. Refuse unsupported formats without touching them; no migrations.
- Serve both `outpost ui` and ordinary home CLI commands from one on-demand, loopback-only child per home (auto-spawned once a home exists, with cold fallback and `OUTPOST_NO_DAEMON=1`). Keep `--help`, `--version`, `ui`, `ui stop`, `describe`, guidance commands, and missing-home invocations cold. It stops on `outpost ui stop` or after idling, never cancels active work to do so, and installs no services or persistent system changes.
- Keep manager pairing links private and single-use. Never log them, and never trust a recorded PID or port without proof from the running manager.
- Use system Git. Ship no native dependencies.
- Support native Windows with canonical path budgets checked before mutation.
- Add a Changeset for every PR that changes releasable CLI code. Choose the bump by semver.
- Publish one package, `@abijith-suresh/outpost`. Pending changesets drive automatic `dev` builds from `main`. Merging the Changesets version PR publishes stable to `latest`.
- No AI attribution lines in commits, PRs or issues.

## Terms

- **Repository**. A registered remote with an Outpost-owned bare store, created lazily on first use and shared across tickets.
- **Workspace / ticket**. A ticket names a workspace containing one Git worktree per selected repository.
- **Member**. One repository's worktree and branch in a workspace.
- **Base**. The remote branch a ticket branch starts from: an explicit `--base`, the repository default or the remote HEAD, fetched on create.
- **Manifest**. The versioned ticket record of the root, branch, members, their bases and starting commits, and member state (pending, active, retained).
- **Workspace AGENTS.md**. Generated per-workspace guidance with the ticket, member layout and an ownership marker. This repository's agent brief is maintained separately.
- **Manager**. The on-demand, loopback-only browser UI for recorded inventory, repository registration, workspace creation and status checks, and settings. Removal stays in the CLI.

## Issues

Work is tracked in GitHub issues: one spec issue per effort with user stories, and vertical-slice sub-issues with native "blocked by" links. Tickets describe behavior and acceptance criteria, not file paths. Labels: `ready-for-agent`, `ready-for-human`, `owner-review` (the owner reviews the PR), `needs-triage`, `needs-info`.

## Sources of Truth

| Fact | Where |
| --- | --- |
| Product intent | The Project and Non-negotiables above, plus the relevant spec issue |
| Runtime behavior and safety | Code and tests |
| Commands and dependencies | Package manifests and npm lockfile |
| CI and publishing | GitHub Actions workflows |
| How to work here | [CONTRIBUTING.md](CONTRIBUTING.md) |

Code and tests are the authority for what Outpost does.

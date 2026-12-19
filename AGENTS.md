# Outpost agent brief

## The Project

A user asks a coding agent to create TCK-1234 for pricing-service and user-service.
The agent uses the Outpost skill and CLI to create one folder with a new Git worktree and branch per repository. It can check status and remove the ticket later. People can open the manager with `outpost ui`. Both clients use the same local daemon.

## Non-negotiables

- Prove ownership and check every member before mutating a workspace. Refuse to delete, overwrite or adopt unverified state.
- Managed repositories only. Registration persists a credential-free remote URL, an id and settings. It never clones, fetches or depends on the source clone afterwards.
- Every online create fetches the selected base first and never falls back silently. `--offline` uses cached bases only. Dry runs never fetch or mutate state. Outpost never pushes or deletes remote branches.
- New branches never reset, adopt or track an existing branch.
- Removal refuses uncommitted, untracked and ignored files and modified guidance unless the agent passes `--force` after the user approves. `--force` never overrides locked, foreign or unconfirmed worktrees, never deletes a folder recursively and never authorizes branch deletion.
- Delete a ticket branch only when its exact tip is contained in a base fetched during that removal, or when the user approves that exact tip. Otherwise keep it and keep its record.
- Outpost never prompts. The skill handles natural language, discovery and consent.
- Unregistering a repository preserves its storage, branches and objects.
- Settings apply to future workspaces. Existing roots, membership and guidance stay in place.
- Version persisted state. Refuse unsupported formats without touching them. Never migrate them.
- Run all domain operations in one daemon per home, started on demand. No in-process fallback. The CLI and browser share one protocol and render the results. Help, version and `describe` stay local.
- Listen only on `127.0.0.1`. Install no services or persistent system changes. Stop after 30 idle minutes or on request. Refuse new work while stopping and let active work finish.
- Never trust a recorded PID or port. Require proof from the daemon on the same connection before sending any secret. Keep pairing links private and single-use. Never log links, tokens, arguments or environment variables.
- Use system Git. Ship no native dependencies.
- Support native Windows with canonical path budgets checked before mutation.
- Add a Changeset for every PR that changes releasable CLI code. Choose the bump by semver.
- Publish one package, `@abijith-suresh/outpost`. Pending changesets drive automatic `dev` builds from `main`. Merging the Changesets version PR publishes stable to `latest`.
- No AI attribution lines in commits, PRs or issues.

## Terms

- **Repository**. A registered remote with an Outpost-owned bare store, created lazily on first use and shared across tickets.
- **Workspace / ticket**. A ticket names a workspace containing one Git worktree per selected repository.
- **Member**. One repository's worktree and branch in a workspace.
- **Base**. The remote branch a ticket branch starts from. Use `--base`, then the repository default, then remote HEAD in order of precedence.
- **Manifest**. The versioned ticket record of the root, branch, members, their bases and starting commits, and member state (pending, active, retained).
- **Workspace AGENTS.md**. Generated per-workspace guidance with the ticket, member layout and an ownership marker. This repository's agent brief is maintained separately.
- **Daemon**. The process that owns Git and state operations for one `OUTPOST_HOME`. It serializes mutations and serves the manager.
- **Manager**. The browser client for repositories, workspace creation and status, and settings. Workspace removal stays in the CLI.

## Issues

Track each effort in a GitHub spec issue with user stories and vertical-slice sub-issues. Use native "blocked by" links. Tickets describe behavior and acceptance criteria, not file paths. Use `ready-for-agent`, `ready-for-human`, `owner-review` (the owner reviews the PR), `needs-triage` or `needs-info`.

## Sources of Truth

| Fact | Where |
| --- | --- |
| Product intent | The Project and Non-negotiables above, plus the relevant spec issue |
| Runtime behavior and safety | Code and tests |
| Commands and dependencies | Package manifests and npm lockfile |
| CI and publishing | GitHub Actions workflows |
| How to work here | [CONTRIBUTING.md](CONTRIBUTING.md) |

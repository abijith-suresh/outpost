# Outpost agent brief

A local Git workspace CLI for coding agents.

## The Project

Outpost creates deterministic ticket workspaces across repositories using Git worktrees. Coding agents use it to start, inspect, resume and remove ticket work. Outpost preserves state it cannot prove it owns. Humans can start a local manager UI explicitly.

## Non-negotiables

- Prove ownership and check every member before mutating a workspace. Refuse to delete, overwrite or adopt unverified state.
- Fetch during workspace creation only for an explicit fresh base. Dry runs never fetch or mutate state.
- Refuse to remove dirty worktrees. Require explicit interactive approval before deleting modified or foreign workspace guidance.
- Unregistering a repository preserves its storage, branches and objects.
- Settings apply to future workspaces. Existing roots, membership and guidance stay in place.
- Version persisted state so older writers refuse formats they cannot safely update.
- Keep ordinary CLI commands daemon-free. Start the manager only on explicit foreground invocation.
- Use system Git. Ship no native dependencies.
- Support native Windows with canonical path budgets checked before mutation.
- Add a Changeset for every PR that changes releasable CLI code. Choose the bump by semver.
- Publish one package, `@abijith-suresh/outpost`. Pending changesets drive automatic `dev` builds from `main`. Merging the Changesets version PR publishes stable to `latest`.
- No AI attribution lines in commits, PRs or issues.

## Terms

- **Repository**. An Outpost-owned managed mirror or a registered local clone whose storage is borrowed.
- **Workspace / ticket**. A ticket names a workspace containing one Git worktree per selected repository.
- **Member**. One repository's worktree and branch in a workspace.
- **Base**. The starting commit for a new branch, selected from a local ref or commit, a cached remote branch, or an explicitly fetched remote branch.
- **Manifest**. The versioned workspace record that freezes the root, member identities, paths and original base provenance.
- **Workspace AGENTS.md**. Generated per-workspace guidance with the ticket, member layout and an ownership marker. This repository's agent brief is maintained separately.
- **Manager**. The foreground, loopback-only browser UI for recorded inventory, repository registration and settings.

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

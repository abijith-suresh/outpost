# @abijith-suresh/outpost

## 1.0.0

### Major Changes

- 74ef7ae: **CLI wording and commands.** Output, help and errors use one vocabulary with the manager: workspace, add and remove, local copy, worktrees folder, guidance, and Outpost for the background process.
  
  - `outpost config show` is now `outpost config list`. Use `outpost config get worktrees-root` to print one setting, and `outpost config set worktrees-root <path>` in place of `config set worktreesRoot`.
  - `outpost ui` opens the manager in your browser. `--print` prints the private link instead, and `--open` is gone. If no browser opens, `outpost ui` prints the link when run in a terminal and otherwise exits 1 without printing it.
  - JSON: `extraInstructions` is now `guidance` in `config list`, and a new workspace's AGENTS.md heads that text `## Guidance`. A dry run's `base` is the real branch name, or `null` when the remote's default branch was never seen. `status` adds `commits` per repository and reports a locked worktree as a `locked` blocker, so a workspace with a locked worktree now returns `ready: false` and exits 1. Removal blockers add `overridable` and, for `dirty`, the `files` that would be lost. `ambiguous-remote` errors list the clone's remotes in `remotes`. The new error reason `workspace-changed` means a workspace changed after its removal plan was reviewed.
  - `outpost remove` exits 0 when a branch is kept only because it isn't merged, and prints the exact `--discard-branch` command to delete it. It exits 1 when it couldn't fetch a base or the base no longer exists.
  - `outpost repo add` checks the remote once and refuses one it can't reach. `--offline` adds it without checking.
  - `config.json` and `repos.json` use new format versions. Outpost reports earlier homes as `unsupported-state` and never migrates them. Set `OUTPOST_HOME` to a new folder, add your repositories again and set your worktrees folder and guidance again.
- dffd5a8: **Upgrading from 0.0.x.** Use Node.js 24.19.0+ and Git 2.36+. Outpost leaves unsupported data untouched. Finish old workspaces with Git or the release that created them. Set `OUTPOST_HOME` to a new directory and add your repositories again. The same steps apply to dev builds that report `unsupported-state`.
  
  - Skip `init`. Use `create <ticket> --repo <id>` in place of `create --ticket`. The default branch is `feat/<ticket>`.
  - Replace `workspace list`, `workspace show` and `workspace remove` with `list`, `status` and `remove`. Use `repo list` in place of `repo show`. Creation fetches the base automatically, so `repo fetch` is gone.
  - Commands no longer prompt. Use the CLI instead of importing `runCli`. JSON errors now have `reason`, `message`, `retryable` and `action`. Read the process exit status instead of `exitCode`.
- 7dbe1ec: **Ticket workspaces.** Add a remote URL or clone path with `outpost repo add`. Each ticket gets a new branch and worktree per repository. Online creation stops if a fetch fails. Use `--offline` only when a base fetched earlier is acceptable.
  
  Removal, from the CLI or the manager, checks every repository. Ignored files, uncommitted work and edited guidance block removal by default. Removal deletes a branch only when its exact tip is in the freshly fetched base or you approve that tip with `--discard-branch`. Otherwise Outpost keeps the branch and its record.
- 7dbe1ec: **Changes since the dev builds.** The CLI and browser share one background Outpost process per home. Sandboxes must allow loopback access to `127.0.0.1`.
  
  - Use `outpost ui` instead of `manage`, `outpost daemon stop` instead of `ui stop` and `outpost daemon run --port <port>` instead of `ui --port`. The `OUTPOST_NO_DAEMON` bypass is gone.
  - Replace `repo register` and `repo restore` with `repo add`, and `repo tag` with `repo set`. The `--retained` filter is gone. Removing a repository still keeps its local copy.
  - Replace `new` with `create` and `workspace resume` with `status`. Creation always uses Outpost's local copies and new branches. It drops `--remote`, `--base-source` and `--reuse-branch`.
  - The `skill` and `update` commands are gone. Install or update with `npm install -g @abijith-suresh/outpost` followed by `npx skills add abijith-suresh/outpost`.
  - Use `help` and `describe` for command syntax. The `docs` command, man page and generated JSON schemas are gone. Use `error.reason` instead of `error.code`.

### Minor Changes

- 74ef7ae: **Manager.**
  
  - Workspaces is the first page. Status updates on its own and shows only real changes: commits, local changes and anything that would stop removal.
  - Remove a workspace from the manager. It shows the plan first, lists files that would be lost before you choose Remove anyway, and deletes an unmerged branch only when you tick it.
  - Creating a workspace shows each repository's real base branch, which you can change per repository. If a fetch fails, you can create from bases fetched earlier.
  - Repositories show their real base branch and a short remote. Each row has Edit and Remove…, and Remove checks first whether a workspace uses the repository. Adding a repository checks the remote and offers Add without checking when it can't be reached.
  - Settings is a two-column form for the worktrees folder and guidance, with Save and Discard when something changed, plus appearance.
  - The footer shows the Outpost version. A paired browser stays signed in across reloads and new tabs until Outpost stops. Stop it with `outpost daemon stop`; the manager no longer has a Stop button.

### Patch Changes

- ff23569: **Windows reliability.**
  
  - `outpost remove` refuses to start while a terminal, coding agent or other program is working in one of the workspace's folders, and names the folder. Before, Git deleted part of the worktree, and Outpost could no longer finish the removal. The blocker's code is `in-use`.
  - `outpost daemon stop` and other commands no longer fail with `EPERM` when they run while Outpost is stopping.
  
  **On every platform.** Commands no longer fail with `ECONNRESET` when several of them start Outpost while an older one is closing. Outpost reports why it couldn't start even when the reason is still being written. `outpost remove` runs fewer Git commands, and its JSON includes `fingerprint` only for `--dry-run`.

## 0.0.26

### Patch Changes

- db478e7: Migrate linting and formatting from ESLint and Prettier to Biome. No behavioral or API changes.
- 647557e: Bump grouped minor and patch dependencies
- 0c1d2a1: Declare the published CLI's supported runtime as Node.js 24 only, starting at the verified LTS baseline `24.19.0`.
- 4299d8c: Reject empty semantic identifiers and ASCII control characters before state, filesystem, or Git operations.
- 77ff5e7: Update the development TypeScript toolchain to 7.0.2. The website workspace stays on 6.0.3 because `@astrojs/check` does not support TypeScript 7 yet. No runtime or API changes.

## 0.0.25

### Patch Changes

- b3be244: Reorganize Outpost into npm workspaces while preserving the published CLI contract

## 0.0.24

### Patch Changes

- e0ea55e: Reject unsupported and trailing CLI arguments before dispatching commands
- bccfd04: Add central workspace manifests with atomic writes, ticket locking, transactional create/rollback, manifest-backed list/show/remove, and repo-remove safety checks.
- d65d64e: Add Astro marketing landing page as a standalone website package
- 87d81b5: Make --json a complete machine-readable contract with stable error envelopes
- 1f3e1dc: Add a dedicated executable entry point so the packaged CLI starts through npm bin shims, propagates command exit codes to the process, and remains side-effect-free when imported.
- c0c8fbf: Add command-level help and machine-readable introspection via outpost describe
- 3236ffa: Generate workspace AGENTS.md with SHA-256 marker, ownership classification, and transactional creation/removal integration.

## 0.0.23

### Patch Changes

- 3fe3877: Write config and repository registry state atomically, and centralize create and workspace path containment checks.
- c9cc085: Replace collision-prone repository IDs with canonical network and local identities, hierarchical managed paths, and duplicate registry validation.

## 0.0.22

### Patch Changes

- 906b6a3: Report corrupt doctor config or repo registry state as an error instead of ok.
- 0a7e811: Reject unsafe workspace ticket arguments before resolving show or remove paths.

## 0.0.21

### Patch Changes

- d206768: Clean up temp test directories between tests to prevent stale state collisions
- 6d3a5b4: Remove demo list command from README commands table
- d7627cf: Add config schema version migration path with clear error for future versions
- 32010bb: Update CONTRIBUTING.md project structure with missing files

## 0.0.20

### Patch Changes

- dce190c: Validate ticket and type inputs in interactive create prompt and handle SIGINT gracefully
- 531f8f5: Prune git worktree entries from bare repos when removing a workspace
- 5f6c619: Rewrite README with install instructions, usage, and command reference
- 7693fc6: Show git clone and fetch stderr output for better error diagnosis
- d20caec: Remove demo list command stub

## 0.0.19

### Patch Changes

- a042f63: Add workspace remove command to delete ticket workspaces and their worktrees
- 6f267c7: Split monolithic test file into focused files per command domain and extract shared helpers
- 3a7f812: Use PAT for changesets step so CI triggers run on generated release PRs

## 0.0.18

### Patch Changes

- ded46a8: feat: add repo remove command to delete an imported repository

## 0.0.17

### Patch Changes

- 5c6e78e: Add the `outpost create` command for planning and creating managed ticket worktrees, including interactive prompting and dry-run support.
- 5c6e78e: Add `workspace show` and `workspace list` for inspecting created ticket workspaces.

## 0.0.16

### Patch Changes

- 318f63e: Add `outpost repo fetch --all [--json]` with per-repo results, partial failure reporting, and fetch exit codes.

## 0.0.15

### Patch Changes

- 7e5e458: Make `--version` work as a global flag anywhere in argv while keeping `--help` precedence.

## 0.0.14

### Patch Changes

- 8dec8e0: Make `--help` work as a true global flag anywhere in argv.

## 0.0.13

### Patch Changes

- a54e1a1: Print plain error messages for known command failures while keeping unknown-command guidance unchanged.

## 0.0.12

### Patch Changes

- 4ad67db: Add `--remote <name>` support to `outpost repo add` for multi-remote repositories.

## 0.0.11

### Patch Changes

- 1d46e5c: Add `repo show`, include repo ids in `repo list`, and clarify the multi-remote `repo add` error text.

## 0.0.10

### Patch Changes

- 9e9e19c: Add repo health diagnostics to `repo list` output.

## 0.0.9

### Patch Changes

- 25b924b: Extend `outpost doctor` to report degraded status when managed repositories are missing from disk.

## 0.0.8

### Patch Changes

- 0e0d09b: Enhance `outpost doctor` with Outpost initialization and repo registry details.

## 0.0.7

### Patch Changes

- 4da548c: Add a basic `outpost repo list` command.

## 0.0.6

### Patch Changes

- 68773c4: Persist imported repositories in a versioned repo registry and initialize that registry during `outpost init`.

## 0.0.5

### Patch Changes

- 020dd9a: Add managed bare-repo import for `repo add`, create a dedicated repos root during init, and automatically dispatch CI for Changesets release branches.

## 0.0.4

### Patch Changes

- 900f18a: Add a read-only `repo add` preflight command that validates local Git repositories against initialized Outpost configuration.

## 0.0.3

### Patch Changes

- 2346f38: Add an Effect-based CLI foundation with a real `init` command, validated config bootstrap, and async runtime-backed command execution.

## 0.0.2

### Patch Changes

- 92ade74: Add a minimal production-grade CLI baseline with help output, structured command routing, doctor checks, demo list output, and JSON support.

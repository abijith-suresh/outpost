# @abijith-suresh/outpost

## 1.0.0

### Major Changes

- dffd5a8: First stable release.
- 7dbe1ec: Outpost now manages repositories by remote URL, with one command per step of the ticket loop: `repo add`, `create`, `status`, `list` and `remove`. `init`, `new`, the `workspace` commands, `repo fetch`, `repo show`, `repo restore`, `repo register`, `--reuse-branch` and all interactive prompts are gone. The `--json` contract is version 5.0.0.
  
  Homes written by 0.0.x releases or earlier 1.0.0 dev builds are refused with `unsupported-state` and left untouched. To upgrade, finish the old tickets with Git or the release that made them, then point `OUTPOST_HOME` at a new directory, or move `~/.outpost` aside, and register your repositories again with `outpost repo add`.

### Minor Changes

- b844dfe: Polish the manager: system, light and dark appearance, a collapsible sidebar and an accessible narrow-screen menu. Settings open ready to edit with plain explanations. Tags are entered as keyboard-friendly chips. Actions finish faster, show success in short toasts and keep errors visible with a way to recover. The sign-out button is gone, and Stop manager explains what stays intact.
- f46b0f3: Choose a repository's default base from the remote's real branches. In the manager, Add and Edit repository offer a searchable, keyboard-friendly branch list that loads on demand, can be refreshed, and has a clear "Use remote default" choice that follows the remote HEAD. `outpost repo add --base` and `outpost repo set --base` now check that a new or changed default base exists on the remote before saving, and report an unreachable remote (`fetch-failed`) apart from a missing branch (`base-missing`) without changing anything. Tag edits, `--clear-base`, registration without a base, dry runs and offline creates never contact the remote. The remote HEAD is never changed, and `create --base` still picks another base for one ticket, such as a hotfix. Command metadata reports these commands as `network: verify`, and the `--json` contract is version 6.1.0.
- 2d7cd06: Harden `skill install` and `update`: a cancelled Skills CLI picker no longer reports success (the lock entry must actually change), picked agents are stored only when the picker changed them, non-interactive installs use a bounded agent list (universal plus the host agent) instead of bare `-y`, and a declined preference's agents are never replayed. `update` failures now report the version the installed entry actually reports (`reportedVersion`) and recovery targets it. The first-run prompt also skips more agent environments.
- 92a80f4: Add `outpost skill install`, `outpost skill remove` and `outpost skill status` for the bundled agent skill. In a terminal, install delegates agent choice to the Skills CLI picker and remembers the picked agents; the choice is stored in a separate `preferences.json` so older CLIs sharing the home still work. Add a one-time first-run offer in interactive terminals (skipped for agents and scripts) and `outpost update [--channel dev|stable] [--check]` for global npm installs. `update` stops the manager UI gracefully first, verifies the newly installed binary, and refreshes an installed skill. The machine contract adds these commands.
- 7dbe1ec: Create ticket workspaces from registered repositories. `outpost repo add` saves a credential-free remote URL, read from a clone path if you pass one, and never clones or fetches. `outpost create <ticket>` makes one folder with a new `feat/<ticket>` branch and worktree per repository. It fetches each base first and stops if a fetch fails. `--offline` uses bases cached by an earlier create instead. Existing branches are never reset or reused. `outpost status` and `outpost list` report tickets without fetching.
- 7dbe1ec: `outpost remove` checks every member before changing anything. It refuses uncommitted, untracked and ignored files unless you pass `--force`, which never overrides locked, foreign or unconfirmed worktrees. A ticket branch is deleted only when its tip is in the base fetched during that removal, or when you approve that exact tip with `--discard-branch`. Otherwise the branch is kept. Outpost never pushes or deletes remote branches.
- 7dbe1ec: Add a bundled agent skill, offline docs and command schemas, and `outpost ui`, a browser manager on your machine for registering repositories, creating and checking workspaces, and changing settings. It runs in the background and gives you a private one-time link. Removal stays in the CLI.
- 74ffa43: Replace the foreground `outpost manage` with `outpost ui`. It starts the local manager in the background, or reconnects to the running one, then gives back your terminal. `outpost ui` prints a private link that works once within 5 minutes. `outpost ui --open` opens your browser without printing the link. `outpost ui stop` stops the manager, and so does 30 minutes without an action. Stopping lets an active action finish instead of cancelling it. `outpost manage` now points to `outpost ui`. The machine contract is now 6.0.0.
- 7fceb79: Serve CLI commands from the shared on-demand background process per home once a home exists, with automatic cold fallback and `OUTPOST_NO_DAEMON=1` to force cold execution. `--help`, `--version`, `ui`, `ui stop`, `describe`, guidance commands, and commands before a home exists stay cold. CLI requests carry caller `cwd`, environment, TTY info, and cancellation signals, verify the daemon's version and build identity, and count toward the 30-minute idle timer.

### Patch Changes

- 7dbe1ec: On Windows, Outpost enables Git long-path handling for its own commands and refuses a store or worktree path that exceeds its length limits before changing anything.
- ef1fe39: Make the update tests independent of the package version so they pass under the dev-build version stamp as well as unstamped.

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

---
"@abijith-suresh/outpost": major
---

**CLI wording and commands.** Output, help and errors use one vocabulary with the manager: workspace, add and remove, local copy, worktrees folder, guidance, and Outpost for the background process.

- `outpost config show` is now `outpost config list`. Use `outpost config get worktrees-root` to print one setting, and `outpost config set worktrees-root <path>` in place of `config set worktreesRoot`.
- `outpost ui` opens the manager in your browser. `--print` prints the private link instead, and `--open` is gone. If no browser opens, `outpost ui` prints the link when run in a terminal and otherwise exits 1 without printing it.
- JSON: `extraInstructions` is now `guidance` in `config list`, and a new workspace's AGENTS.md heads that text `## Guidance`. A dry run's `base` is the real branch name, or `null` when the remote's default branch was never seen. `status` adds `commits` per repository and reports a locked worktree as a `locked` blocker, so a workspace with a locked worktree now returns `ready: false` and exits 1. Removal blockers add `overridable` and, for `dirty`, the `files` that would be lost. `ambiguous-remote` errors list the clone's remotes in `remotes`. The new error reason `workspace-changed` means a workspace changed after its removal plan was reviewed.
- `outpost remove` exits 0 when a branch is kept only because it isn't merged, and prints the exact `--discard-branch` command to delete it. It exits 1 when it couldn't fetch a base or the base no longer exists.
- `outpost repo add` checks the remote once and refuses one it can't reach. `--offline` adds it without checking.
- `config.json` and `repos.json` use new format versions. Outpost reports earlier homes as `unsupported-state` and never migrates them. Set `OUTPOST_HOME` to a new folder, add your repositories again and set your worktrees folder and guidance again.

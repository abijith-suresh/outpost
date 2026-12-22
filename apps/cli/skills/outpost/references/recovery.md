# Recovery

Use `error.reason` to choose a response. Read `error.message` and `error.action`
for specifics. Even when `error.retryable` is true, check the result of a
mutation before repeating it. Preserve files and report any uncertainty.

| Reason | Next step |
| --- | --- |
| `daemon-unavailable` | Check `outpost daemon status --json`. Wait if stopping. If the sandbox blocks loopback, request permission for `127.0.0.1`. Run `outpost daemon run` in a terminal to diagnose startup. Foreground mode also needs loopback. Never kill a recorded PID or expose daemon files. |
| `interrupted` | The outcome is unknown. Never replay automatically. Inspect the workspace or reread the affected settings or repository. See [interrupted creation](#interrupted-creation). |
| `unauthorized` | For the manager, Outpost may have stopped. Open it again as the [skill](../SKILL.md#repositories-settings-and-manager) describes. If CLI access fails, check the home and `outpost daemon status --json` and report the refusal. Never copy a token or link. |
| `lock-held` | Wait for active work. Inspect `data.lock` from `outpost doctor --json`. Never delete a lock based on age. After a crash, verify the owner is gone and get user approval before removing the lock. |
| `invalid-arguments` | Check `outpost help <command>` and correct the input. For Windows path limits, choose a shorter worktrees folder for future work. |
| `repo-missing` | Check `outpost repo list --json` for the intended id. |
| `repo-exists` | Match id and URL. Reuse the matching repository or pick another `--id`. Preserve any existing local copy. |
| `repo-in-use` | Report the workspaces that use it. Leave them intact unless the user requests removal. |
| `ambiguous-remote` | Ask which of the clone's remotes in `error.remotes` to use, then pass `--remote <name>`. |
| `workspace-missing` | Check the ticket and home with `outpost list --json` and `outpost doctor --json`. |
| `workspace-exists` | Inspect with `outpost status <ticket> --json`. Leave an unrecorded folder alone and ask for another ticket. |
| `workspace-changed` | The workspace changed after the manager showed its removal plan. Run the [removal dry run](../SKILL.md#remove-a-workspace) again and renew consent. |
| `branch-exists` | Agree on another `--type` or `--branch`. Never reset or adopt an existing branch. |
| `fetch-failed` | Check the URL, access and connectivity. Retry online once resolved. Ask before using bases fetched earlier, or before adding a repository with `--offline`. |
| `base-missing` | Check the branch name. Offline, specify a `--base` fetched earlier or arrange an online create. |
| `unsupported-state` | Keep the old home intact. Finish old workspaces with Git or the release that made them. For new work, agree on a fresh `OUTPOST_HOME` and add repositories again. |
| `invalid-state`, `operation-failed` | Inspect the reported paths and `outpost doctor --json`. Read `data.problems`, check workspace status and preserve the records. Never edit them to bypass a check. |

## Interrupted creation

After Ctrl+C, a lost connection or a failed create, allow rollback to finish.
Outpost can remove clean worktrees it confirmed at the starting commit.
A crash or later edits can leave members behind.

1. Check `outpost doctor --json` for a lock and `outpost list --json` for the
   ticket. If it has a workspace, run `outpost status <ticket> --json`. Resume
   only when the members match and the workspace is ready.
2. For `unconfirmed`, inspect the member's local copy (`store`) with
   `git -C <store> worktree list` and `git -C <store> branch --list <branch>`.
   Never adopt or delete uncertain work. Ask the user to resolve ownership.
   Removal can drop an empty pending member once its path, worktree and
   branch are all absent.
3. If the workspace is absent, check for leftover paths or branches. Dry-run
   again before retrying. Never overwrite leftovers.

## Blocked removal

Read `data.blockers[].code` for removal and `data.members[].blockers[].code`
for status. A `partial` removal may already have removed some members.
Check status, resolve the cause and repeat the [removal dry run](../SKILL.md#remove-a-workspace).

- `dirty`, `missing`, `agents-modified` require [explicit consent](../SKILL.md#remove-a-workspace).
  `--force` cannot override other blockers.
- `wrong-branch`, `detached` require preserving commits before returning to
  the expected branch. Ask before changing the checkout.
- `foreign` can also mean another worktree inside the member, often one a coding
  agent made. Ask before moving or removing it.
- For `foreign`, `unknown` or `locked`, check the path, mounted
  drives and Git worktree registrations. Never unlock or replace work blindly.
- For `in-use` (Windows), a program has a folder of the worktree open. Leave it
  if that's your own shell. Ask the user to close anything else.
- For `untrusted`, verify the repository, its local copy and remote with
  the user. For `changed`, inspect the new state and renew any affected consent.
- See [interrupted creation](#interrupted-creation) for `unconfirmed` and
  [kept branches](#kept-branches) for `worktree-removed`.

## Kept branches

For each `data.members[].branch.outcome` of `kept`, report the branch's
`name`, `tip` and `reason` and the member's `store` (its local copy). A missing
base, offline removal or failed fetch leaves the branch in place. After a
merge, dry-run and rerun removal online to check containment. For `checked-out` or
`symbolic-ref`, inspect Git before continuing. For `approval-stale`, get
[new approval for the current tip](../SKILL.md#remove-a-workspace).

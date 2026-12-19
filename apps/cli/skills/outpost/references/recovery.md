# Recovery

Use `error.reason` to choose a response. Read `error.message` and `error.action`
for specifics. Even when `error.retryable` is true, check the result of a
mutation before repeating it. Preserve files and report any uncertainty.

| Reason | Next step |
| --- | --- |
| `daemon-unavailable` | Check `outpost daemon status --json`. Wait if stopping. If the sandbox blocks loopback, request permission for `127.0.0.1`. Run `outpost daemon run` in a terminal to diagnose startup. Foreground mode also needs loopback. Never kill a recorded PID or expose daemon files. |
| `interrupted` | The outcome is unknown. Never replay automatically. Inspect the ticket or reread the affected settings or registration. See [interrupted creation](#interrupted-creation). |
| `unauthorized` | For a browser session, reopen with `outpost ui --open`. If CLI access fails, check the home and daemon status and report the refusal. Never copy a token or link. |
| `lock-held` | Wait for active work. Inspect `data.lock` from `outpost doctor --json`. Never delete a lock based on age. After a crash, verify the owner is gone and get user approval before removing the lock. |
| `invalid-arguments` | Check `outpost help <command>` and correct the input. For Windows path limits, choose a shorter root for future work. |
| `repo-missing` | Check `outpost repo list --json` for the intended id. |
| `repo-exists` | Match id and URL. Reuse the matching registration or pick another `--id`. Preserve any existing store. |
| `repo-in-use` | Report the dependent tickets. Leave them intact unless the user requests removal. |
| `ambiguous-remote` | Ask which clone remote to use, then pass `--remote <name>`. |
| `workspace-missing` | Check the ticket and home with `outpost list --json` and `outpost config show --json`. |
| `workspace-exists` | Inspect with `outpost status <ticket> --json`. Leave an unrecorded folder alone and ask for another ticket. |
| `branch-exists` | Agree on another `--type` or `--branch`. Never reset or adopt an existing branch. |
| `fetch-failed` | Check access and connectivity. Retry online once resolved. Ask before using cached bases. |
| `base-missing` | Check the branch name. Offline, specify a previously fetched `--base` or arrange an online create. |
| `unsupported-state` | Keep the old home intact. Finish old tickets with Git or the release that made them. For new work, agree on a fresh `OUTPOST_HOME` and register repositories again. |
| `invalid-state`, `operation-failed` | Inspect the reported paths and `outpost doctor --json`. Read `data.problems`, check ticket status and preserve the records. Never edit them to bypass a check. |

## Interrupted creation

After Ctrl+C, a lost connection or a failed create, allow rollback to finish.
Outpost can remove clean worktrees it confirmed at the starting commit.
A crash or later edits can leave members behind.

1. Check `outpost doctor --json` for a lock and `outpost list --json` for the
   ticket. If recorded, run `outpost status <ticket> --json`. Resume only
   when the members match and the workspace is ready.
2. For `unconfirmed`, inspect the reported store with
   `git -C <store> worktree list` and `git -C <store> branch --list <branch>`.
   Never adopt or delete uncertain work. Ask the user to resolve ownership.
   Removal can drop an empty pending member once its path, registration and
   branch are all absent.
3. If the ticket is absent, check for leftover paths or branches. Preview
   again before retrying. Never overwrite leftovers.

## Blocked removal

Read `data.blockers[].code` for removal and `data.members[].blockers[].code`
for status. A `partial` removal may already have removed some members.
Check status, resolve the cause and repeat the [removal preview](../SKILL.md#remove-a-ticket).

- `dirty`, `agents-modified` require [explicit consent](../SKILL.md#remove-a-ticket).
  `--force` cannot override other blockers.
- `wrong-branch`, `detached` require preserving commits before returning to
  the expected branch. Ask before changing the checkout.
- `foreign` can also mean another worktree inside the member, often one a coding
  agent made. Ask before moving or removing it.
- For `missing`, `foreign`, `unknown` or `locked`, check the path, mounted
  drives and Git worktree registrations. Never unlock or replace work blindly.
- For `untrusted`, verify the original registration, store and remote with
  the user. For `changed`, inspect the new state and renew any affected consent.
- See [interrupted creation](#interrupted-creation) for `unconfirmed` and
  [kept branches](#kept-branches) for `worktree-removed`.

## Kept branches

For each `data.members[].branch.outcome` of `kept`, report the branch's
`name`, `tip` and `reason` and the member's `store`. A missing base, offline
removal or failed fetch leaves the branch in place. After a merge, preview
and rerun removal online to check containment. For `checked-out` or
`symbolic-ref`, inspect Git before continuing. For `approval-stale`, get
[new approval for the current tip](../SKILL.md#remove-a-ticket).

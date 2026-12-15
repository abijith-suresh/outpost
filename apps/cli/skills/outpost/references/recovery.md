# Recovery decisions

Decide from the JSON `reason`, never from message text. Messages and
`blockers[].message` name the specific path, branch or commit involved.

| Reason | Next step |
| --- | --- |
| `lock-held` | Another Outpost command is running. Wait and retry. If `outpost doctor --json` reports a lock whose process is gone, confirm with the user before deleting the reported lock file. |
| `fetch-failed` | Network or access failure. Nothing was created or saved. Retry when the remote is reachable. Use `--offline` only if the user accepts cached bases. |
| `base-missing` | The base branch does not exist on the remote, or `--offline` has no cached copy. Nothing was saved. Check the name or run an online create. |
| `branch-exists` | A local branch with that name already exists in the store. Pick another `--type` or `--branch`. Outpost never resets or adopts it. |
| `workspace-exists` | Use `outpost status <ticket> --json`. A folder Outpost did not record is never adopted; choose another ticket or move the folder. |
| `repo-exists` | The id or URL is already registered, or a kept store for that id points at a different URL. Reuse the registered id or pass a different `--id`. |
| `ambiguous-remote` | The clone has several remotes. Ask which one and pass `--remote <name>`. |
| `repo-in-use` | Remove the tickets that use the repository, then unregister it. |
| `dirty-worktree` | Show the user the reported files. Discard only with their approval, using `remove --force`. |
| `unsupported-state` | Data from an earlier Outpost release. See below. |
| `invalid-state` | A record is malformed, or the ticket folder is a link or lies outside its root. Outpost touches nothing. Run `outpost doctor --json` and inspect the reported paths. Do not edit Outpost files by hand to clear it. |
| `operation-failed` | Read the message and run `outpost status`. Outpost does not repair state automatically. |

## Blocked removal

`remove` blocks before any change when a member has work that could be lost or
state Outpost cannot prove it owns:

- `dirty`: uncommitted, untracked or ignored files. Commit or copy what matters;
  with the user's approval, retry with `--force`. Ignored files such as `.env`
  are deleted too.
- `agents-modified`: the generated `AGENTS.md` was edited or replaced. Discarding
  it also needs approval and `--force`.
- `detached`, `wrong-branch`: the checkout is not on the ticket branch. Commits
  made there may exist nowhere else. Check out the ticket branch, or keep the work
  on a branch, then retry. `--force` does not override these.
- `foreign`, `unknown`, `locked`: the path is not the recorded Outpost worktree,
  cannot be inspected, or is locked with `git worktree lock`. `--force` does not
  override these. Inspect with `git -C <store> worktree list` and resolve with Git.
- `untrusted`: the repository is no longer registered for the ticket's remote, or
  its store's marker or origin changed. Outpost neither fetches nor removes
  anything. Restore the registration or the store's `remote.origin.url`.
- `unconfirmed`: see interrupted creation below.

Everything is checked again after fetching, so work added meanwhile blocks the
whole removal. A `partial` result means removal stopped at the first failure or
at a member that `changed` just before removal. Completed members are removed and
dropped from the record; the rest are untouched. Fix the cause and run `remove` again.

## Kept branches

Removal deletes a ticket branch only when its exact tip is contained in the base
it has just fetched. Otherwise the branch stays in the repository store
(`members[].store`) and the member is recorded as retained. `status` reports
`worktree-removed` with the branch and tip. Once no worktrees remain, the ticket
folder is removed and the record keeps only the retained branches.

To continue working on a kept branch:

```sh
git -C <store> worktree add <new-path> <branch>
```

To publish it, push from the store, only when the user asks:

```sh
git -C <store> push origin <branch>
```

When the branch is merged later, `outpost remove <ticket> --json` verifies it
again and deletes it. To drop it unmerged, get the user's approval for that exact
tip and run `outpost remove <ticket> --discard-branch <repo>=<tip> --json`.

## Interrupted creation

Create records its intent before changing Git, then marks each member active
once its worktree exists. On a failure or Ctrl+C it removes only what it created
and can still verify: clean worktrees on the new branch at the base commit. Work
added in the meantime stays recorded, and `status` shows it.

After a hard kill, members can stay `unconfirmed`. Outpost cannot prove whether a
path or branch there is its own, so it never adopts or deletes them. Inspect with
`git -C <store> worktree list` and `git -C <store> branch --list <branch>`.
Remove what is unwanted with Git, or move it aside. Then
`outpost remove <ticket> --json` drops the member once neither exists. A crash can
also leave the home lock behind; see `lock-held`.

## Updates refused or failed

`update` returns its outcome as data: a refused or failed update has
`ok: false`, exit 1 and a `code` in `data` (`--check` exits 0 unless the
lookup failed, and a failed skill refresh after a successful update is a
warning with exit 0). It changes nothing beyond what the code says, and
`data.managerStopped` says whether the manager UI was stopped.

- `no-stable-release`: the channel target is a placeholder (`0.0.0` or
  `0.0.0-...`); no usable release exists on that channel yet.
- `downgrade`: the target is older than the installed version and no
  explicit `--channel` asked for it. Run `outpost update --check --json` to
  see the versions, or pass `--channel dev|stable` to switch deliberately.
- `unsupported-install`: this binary is not a global npm install (npx, a local
  checkout, pnpm, bun or yarn). Install the exact version instead:
  `npm install -g @abijith-suresh/outpost@<data.to>`. Never use sudo.
- `update-check-failed`: the registry lookup failed. Check the network and
  npm configuration, then retry.
- `manager-stop-failed`: the manager UI could not be stopped cleanly (it is
  still finishing an active action, or did not answer). Nothing was
  installed. Run `outpost ui stop`, then run update again.
- `install-failed`: npm did not install the target. The message says whether
  the UI was stopped (and restarted when the previous binary still answers).
  Recovery: `npm install -g @abijith-suresh/outpost@<data.reportedVersion>`
  (the version the entry actually reports; fall back to `<data.from>`).
- `verify-failed`: the new files landed (`updated: true`) but the installed
  binary did not report the target version. Recovery:
  `npm install -g @abijith-suresh/outpost@<data.to>`.
- `skill-refresh-failed`: the CLI updated but the agent skill did not; the
  update itself succeeded. Run `outpost skill install --json`.

The first-run skill prompt is skipped for agents and scripts. In a human
terminal it appears once after a successful command; declining stores the
choice, but a timed-out or unanswered prompt stores nothing and may be
offered again on a later run. `OUTPOST_NO_SKILL_PROMPT=1` suppresses it.

## Data from earlier releases

Outpost reads only its current config (version 4), registry (version 5) and
ticket record (version 9). Earlier homes and records report `unsupported-state`
and are never modified. To start over, keep the old home, point `OUTPOST_HOME`
at a new directory (or move `~/.outpost` aside) and register repositories again
with `outpost repo add`. Old worktrees remain ordinary Git worktrees of the old
stores; finish them with Git or with the release that created them.

## Unregistered repositories

`repo remove` keeps the store at `<home>/repos/<id>.git` with its branches and
objects. Registering the same URL under the same id reuses it. A different URL
under that id is refused: choose another id, or move the old store aside after
checking it holds nothing the user needs.

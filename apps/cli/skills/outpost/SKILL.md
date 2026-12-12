---
name: outpost
description: Manage local multi-repository Git workspaces with the Outpost CLI, including repository import, workspace creation, safe resume, inspection, removal and recovery. Use when operating Outpost, not for application code changes inside a worktree.
---

# Outpost

Use `outpost describe <command> --json` for the installed command contract,
including input and output schemas, network access, side effects and retry policy.
Use `--json` for lifecycle commands. Help and version remain text.
Read [commands](references/commands.md) for syntax and
[recovery](references/recovery.md) when an operation fails or returns a partial result.

## Choose the next operation

- For a known existing ticket, use named `workspace resume` inspection. Use
  `outpost doctor --json` to diagnose initialization or recovery.
  `OUTPOST_HOME` selects the home; otherwise it is `~/.outpost`.
- If the home is not initialized, run `outpost init --json` before list commands.
  Then inspect `outpost repo list --json` and `outpost workspace list --json`
  before changing existing repositories or workspaces.
- Import a local checkout with `outpost repo add <path> --json` only when repository
  network access is intended. `outpost repo fetch --all --json` explicitly updates
  managed repositories. Both can access the remote. Create uses cached remote
  refs by default and never falls back to local branches. Select
  `--base-source local` for owned local refs/objects. Only explicit
  `--base-source fresh-remote` authorizes a creation-time fetch.
- Select exact IDs from `repo list`. For the core daily workflow, preview with
  `outpost new <ticket> --repo <id> --dry-run --json` (defaults `--type` to
  `feat` and `--base-source` to `cached-remote`, never fetches, and requires
  explicit `--repo` flags when non-interactive or `--json`; interactive terminal
  invocations without `--repo` prompt with nothing preselected). `outpost new`
  supports managed repositories only. Use repeated
  `--repo` options for multiple repositories (preserving CLI order), then run
  without `--dry-run`. For registered local clones (`local:<id>`), `--tag`,
  `--base-source` (`local` or `fresh-remote`), `--remote`, or `--reuse-branch`,
  use the lower-level
  `outpost create --ticket <ticket> --type <type> --repo <id> --dry-run --json`
  command. Both commands share the same creation core.
  Use `--base <ref>` to choose a ref; omitted refs use each repository's recorded
  managed symbolic HEAD branch, which is not a newly discovered remote default.
  Inspect each member's requested source/ref, resolved ref and immutable starting
  SHA. Fresh previews report `fetch-required` with no resolved fresh SHA and never
  fetch. Fresh execution fails on unavailable refs/network/authentication instead
  of falling back to cache. Local mode cannot use source-only objects absent from
  owned managed storage. Preserve source work until targeted import is supported.
- To attach an existing owned managed local branch to a new ticket, use
  `create --ticket <new-ticket> --type <type> --repo <id> --reuse-branch <name> --dry-run --json`,
  then remove `--dry-run` after inspecting the advisory plan. Do not combine reuse
  with `--base` or `--base-source`. It never fetches or imports source branches.
  All members must already contain the direct local branch and available objects,
  with no other worktree attachment. External alternate pools or object/ref aliases
  are refused; preserve their metadata and source rather than removing links to
  make reuse pass. Results say `branchDisposition: existing`;
  the immutable SHA records branch admission, not a newly created branch/base.
  Existing branches remain user-owned through rollback, cancellation and removal.
  The manifest preserves that distinction.
  Do not delete branches or force a second checkout to resolve a conflict.
- Continue an existing ticket with `outpost workspace resume <ticket> --json`.
  Use its verified paths, current branch/HEAD and working-state facts. Preserve
  `originalBase` as creation history even when current HEAD has advanced. Dirty,
  untracked or diverged owned work on the expected branch can be resumable.
  Inspect partial/not-ready member diagnostics; wrong/detached branches, missing
  or foreign members, unavailable/retained registration and held locks require
  explicit inspection. Resume never fetches, switches branches, resets, repairs,
  adopts, moves paths or overwrites guidance/metadata. Repeating create points to
  resume and cannot fresh-fetch an existing ticket. Missing manifests or crash
  residuals require doctor/manual recovery, not a new create over existing work.
  Manifests in an unversioned or other format version are invalid: Outpost refuses to
  mutate them and never migrates them. Preserve their work and recover with Git.
- Inspect settings with `outpost config show --json`. Set `worktreesRoot` only
  for future workspaces; old workspaces keep their recorded paths. The first
  creation or settings/tag/guidance mutation upgrades metadata so older writers refuse it.
  Keep the newer tool after migration; do not restore stale config over new state.
- Use `repo tag <id> --add <tag> --remove <tag> --json` for optional flat tags on managed or existing-clone records.
  Tags never change storage identity; unregister/restore preserves them.
  `repo list --tag <tag>` and `create --tag <tag>` require every supplied tag.
  Tags filter explicit `--repo` IDs when combined; workspace membership freezes
  at creation and is unaffected by later tag edits.
- Use `guidance set <file> --json` for optional global plaintext instructions,
  `guidance clear --json` to clear them, and `guidance preview` with create's
  selection arguments to inspect the full factual `AGENTS.md` without writes.
  Settings affect future generation and never overwrite existing guidance.
- Read the generated workspace `AGENTS.md` to find child worktrees. Run Git and
  application commands inside the relevant worktree. Read its own `AGENTS.md` if present.
  Navigate using `ticketDirectory`, the absolute workspace root, and returned
  worktree paths. `workspacePath` is relative metadata, not a path from your cwd.
  Verify the current branch before committing. The workspace root is not a repo.
- Preview cleanup with `outpost workspace remove <ticket> --dry-run --json`, then
  remove only when cleanup is intended. Dirty worktrees block removal. Local
  branches are preserved, including work committed after creation.
- Unregister with `outpost repo remove <id> --dry-run --json`, then execute only
  when registration removal is intended and no workspaces or Git links reference
  it. This retains the mirror, local branches and all objects. No storage purge
  is provided. Inspect saved registrations with `repo list --retained --json`
  and `repo show <id> --retained --json`. Use `repo restore <id> --dry-run --json`
  before explicitly restoring. Restore checks the saved identity, ownership and
  path; it never fetches, clones or adopts arbitrary unregistered directories.
  Missing source/remote paths do not require another import. Do not remove or
  replace retained storage to make a failed command pass.
  Push only if the user explicitly authorizes that network action.

## Interpret the result before retrying

Success JSON has `ok: true` and exit code 0. Partial fetch/removal, a resume
result that is partial/not-ready, or an unhealthy doctor result
(`not-initialized`, `degraded`, or `error: ...`) has
`ok: false`, `data` and exit code 1 on stdout. Inspect per-repository results,
`completed`/`remaining`, or doctor `status` and `diagnostics`; do not treat a
partial result as a complete rollback. Errors without results are JSON on stderr with a stable
command `code` plus `reason`, `retryable` and `action`.

A dry run is an advisory snapshot. Execution rechecks state under locks.
`retryable` does not authorize deleting a lock or repeating a mutation blindly.
After a crash, run doctor and inspect the recorded owner, Git worktrees, branches
and files. Outpost does not automatically reap locks or recover artifacts.

Do not edit the generated workspace `AGENTS.md`. Outpost owns it and records its
content hash. Preserve modified or foreign guidance. Non-interactive removal
refuses to delete it; explicit interactive consent is required. Do not add a force
flag or delete files merely to make a failed command pass.

Guidance ships offline. `outpost docs [topic]` reads it, `outpost skill path --json`
locates package assets, and `outpost skill export <directory> --json` explicitly
copies this portable skill to `<directory>/outpost`. Export refuses an existing
destination. It never installs into an agent's configuration automatically.

For an existing local clone, use `repo register <checkout> --name NAME --json`.
This is offline metadata attachment, not import, backup or ownership. Inspect the
returned local ID with repo list/show; unregister/retained inspection/restore
preserve external storage. For a new borrowed ticket use explicit `--base-source
local --base refs/heads/NAME`, a full tags ref, or full commit SHA. No implicit
fetch/default, source import or borrowed existing-branch reuse is supported.
Explicit borrowed create, resume/status and normal remove trust configured Git
clean/smudge/process/LFS tools, which may have effects or network access. Local
means no implicit Outpost Git fetch, not a sandbox. Metadata-only registration/
listing stays offline. Hooks/fsmonitor and lazy object fetch remain disabled.
Do not silently invoke these content/status operations from UI polling.

The manifest freezes original provenance/root/membership and borrowed common plus
owned checkout/admin identity. Advanced dirty work is resumable; removal requires
safe clean owned work and preserves all branches. Failed/cancelled admission
retains branches/reflogs and uncertain checkout/admin/guidance. Inspect doctor and
journals manually, including original SHA and confirmation/unknown status. Do not
reset/recreate/adopt residual paths or infer full rollback from an unchanged HEAD.
Borrowed existing-branch reuse and generic repo fetch remain unsupported. Existing repo add imports its
selected remote into managed storage; managed-only semantics remain unchanged.


For a named borrowed cache use `create --base-source cached-remote --remote NAME
--base branch-or-full-heads-ref` with the usual ticket/type/repo flags. Selection
uses only direct refs/remotes/NAME/BRANCH and available owned objects. No custom
refspec inference, local/default fallback, helper or fetch. Cache is unverified,
possibly stale/manual, not server freshness. Saved-anchor metadata must name one
bounded effective URL; never copy/paste endpoint/helper values into Outpost state.
Manifest6 preserves original named cache/branch/SHA with frozen ownership/root;
local borrowed5 and managed formats remain unchanged. Do not downgrade versions.
Explicit borrowed conversions still trust configured programs and their effects.
Only actual managed origin is accepted explicitly; omitted managed options stay.
Retain interrupted borrowed admission and
use doctor instead of a destructive retry.


For explicit borrowed fresh NEW creation use `--base-source fresh-remote --remote
NAME --base branch-or-full-heads-ref`. All selected members must be borrowed.
Outpost advertises that exact heads ref, fetches the advertised immutable SHA with
no destination, and creates a checked retained receipt. Tracking refs stay unchanged.
Server SHA retrieval failure has no cache/branch/auth fallback. Fresh means observed
advertisement during this invocation, not latest-at-completion or endpoint immutability.
Saved-anchor helpers may run noninteractively and affect networks/shared credential
services; Outpost never copies credentials. Dry-run invokes no helper/transport.
One deadline spans all selected members. No raw URLs/helper output/credentials are
persisted; do not turn on transport tracing or infer arbitrary program isolation.

Manifest7 and completed `receiptInventory` preserve original fresh receipt/SHA facts.
Doctor distinguishes healthy retained inventory from failed/unknown work; inventory
survives successful removal. Missing/moved receipts are observations, not permission
to rewrite provenance or delete work. Lost acknowledgements remain unknown even if
current SHA matches. Partial fetch effects and borrowed branch/reflog/checkout history
are retained; never automatically replay, reset, prune or remove uncertain artifacts.
Older binaries refuse7 and may mislabel healthy inventory in doctor; do not downgrade.


Incoming borrowed fresh objects use `fetch --keep` to select Git's packed route,
even for small transfers. Before the first selected-member transport and immediately
before each fetch, Outpost checks bounded pack/MIDX/file metadata, every possible
loose fanout directory, known replacement/alternate views and any advertised commit
leaf already present. It never scans all loose object contents. Existing selected
commit/tree/blob ownership guards still apply after fetch. Source refs/config/index
and original files are preserved separately from authorized new owned packs/metadata
and effects of trusted programs. New packs, metadata and any remaining keep/temp files
may consume disk even on failed or unknown operations. No persistent `.keep` guarantee,
automatic deletion, pruning or GC is provided. Rechecks do not sandbox arbitrary raw
same-user filesystem races. Known writable object-store directory/pack aliases are refused before transport. Selected loose-leaf aliases still refuse selected-object validation; the packed incoming route does not write through those leaves.

## Human manager

Agents continue using the CLI. A human may explicitly start `outpost manage`, optionally adding `--open`; this foreground manager serves bundled assets and stops with Ctrl+C. Recorded browser inventory never establishes current Git state. Repository import, register/unregister/restore, tag controls, explicit workspace creation and readiness checks, and future settings use shared operations. Unregister preserves repository storage. No implicit UI fetch, content status, lifecycle action or state repair runs during polling. Never treat a lost browser response as permission to replay a mutation.

The shared tag operation and recorded inventory support existing-clone tags.
Borrowed tag controls remain a separate frontend increment; use the CLI today.

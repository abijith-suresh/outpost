---
"@abijith-suresh/outpost": minor
---

`outpost remove <ticket>` checks every member before changing anything. It refuses uncommitted, untracked and ignored files and an edited `AGENTS.md` unless you pass `--force`. A detached or switched checkout, a locked or foreign worktree, or a store whose remote no longer matches the ticket blocks removal even with `--force`. Ticket branches are deleted only when their tip is in the base fetched during that removal, or when `--discard-branch <repo>=<commit>` approves that exact tip. Every other branch is kept and recorded, and `--offline` keeps all of them. `--dry-run` previews removal. Outpost never pushes or deletes remote branches.

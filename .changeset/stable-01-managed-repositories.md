---
"@abijith-suresh/outpost": major
---

**Ticket workspaces.** Add a remote URL or clone path with `outpost repo add`. Each ticket gets a new branch and worktree per repository. Online creation stops if a fetch fails. Use `--offline` only when a base fetched earlier is acceptable.

Removal, from the CLI or the manager, checks every repository. Ignored files, uncommitted work and edited guidance block removal by default. Removal deletes a branch only when its exact tip is in the freshly fetched base or you approve that tip with `--discard-branch`. Otherwise Outpost keeps the branch and its record.

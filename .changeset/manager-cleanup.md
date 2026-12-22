---
"@abijith-suresh/outpost": minor
---

**Manager.**

- Workspaces is the first page. Status updates on its own and shows only real changes: commits, local changes and anything that would stop removal.
- Remove a workspace from the manager. It shows the plan first, lists files that would be lost before you choose Remove anyway, and deletes an unmerged branch only when you tick it.
- Creating a workspace shows each repository's real base branch, which you can change per repository. If a fetch fails, you can create from bases fetched earlier.
- Repositories show their real base branch and a short remote. Each row has Edit and Remove…, and Remove checks first whether a workspace uses the repository. Adding a repository checks the remote and offers Add without checking when it can't be reached.
- Settings is a two-column form for the worktrees folder and guidance, with Save and Discard when something changed, plus appearance.
- The footer shows the Outpost version. A paired browser stays signed in across reloads and new tabs until Outpost stops. Stop it with `outpost daemon stop`; the manager no longer has a Stop button.

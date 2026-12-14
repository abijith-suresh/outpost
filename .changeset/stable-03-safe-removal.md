---
"@abijith-suresh/outpost": minor
---

`outpost remove` checks every member before changing anything. It refuses uncommitted, untracked and ignored files unless you pass `--force`, which never overrides locked, foreign or unconfirmed worktrees. A ticket branch is deleted only when its tip is in the base fetched during that removal, or when you approve that exact tip with `--discard-branch`. Otherwise the branch is kept. Outpost never pushes or deletes remote branches.

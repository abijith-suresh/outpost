---
"@abijith-suresh/outpost": minor
---

Create ticket workspaces from registered repositories. `outpost repo add` saves a credential-free remote URL, read from a clone path if you pass one, and never clones or fetches. `outpost create <ticket>` makes one folder with a new `feat/<ticket>` branch and worktree per repository. It fetches each base first and stops if a fetch fails. `--offline` uses bases cached by an earlier create instead. Existing branches are never reset or reused. `outpost status` and `outpost list` report tickets without fetching.

---
"@abijith-suresh/outpost": minor
---

`outpost create <ticket>` makes a ticket folder with one new branch and worktree per repository, selected with `--repo` or `--tag`. Every online create fetches each repository's base first, from `--base`, the repository's default base or the remote's default branch. A failed fetch is an error, never a silent fallback. `--offline` starts from bases cached by an earlier create and fails when one is missing. `--dry-run` shows the plan without network access or writes. Branches are named `feat/<ticket>` by default, or `--type` and `--branch` choose another name. They never track the base, and an existing branch or ticket is refused instead of being reset or reused. Each ticket folder gets a generated `AGENTS.md` describing the layout. `guidance preview`, `guidance set` and `guidance clear` show or change it, and `config set worktreesRoot` moves the folder for future tickets. Existing tickets stay where they are.

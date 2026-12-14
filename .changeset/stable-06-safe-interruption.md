---
"@abijith-suresh/outpost": minor
---

Commands that change state run one at a time under a home lock and record their intent before Git runs. An interrupted or failed create rolls back only the branches and worktrees it made and can still confirm are untouched. Anything else is left in place for you to inspect. `outpost doctor` reports Git, state, store and ticket health and exits 1 when something is wrong. Git commands time out after 120 seconds by default; set `OUTPOST_GIT_TIMEOUT_MS` to change the limit.

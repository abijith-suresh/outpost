---
"@abijith-suresh/outpost": patch
---

**Windows reliability.**

- `outpost remove` refuses to start while a terminal, coding agent or other program is working in one of the workspace's folders, and names the folder. Before, Git deleted part of the worktree, and Outpost could no longer finish the removal. The blocker's code is `in-use`.
- `outpost daemon stop` and other commands no longer fail with `EPERM` when they run while Outpost is stopping.

**On every platform.** Commands no longer fail with `ECONNRESET` when several of them start Outpost while an older one is closing. Outpost reports why it couldn't start even when the reason is still being written. `outpost remove` runs fewer Git commands, and its JSON includes `fingerprint` only for `--dry-run`.

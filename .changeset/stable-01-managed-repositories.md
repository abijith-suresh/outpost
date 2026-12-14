---
"@abijith-suresh/outpost": major
---

Outpost now manages repositories by remote URL, with one command per step of the ticket loop: `repo add`, `create`, `status`, `list` and `remove`. `init`, `new`, the `workspace` commands, `repo fetch`, `repo show`, `repo restore`, `repo register`, `--reuse-branch` and all interactive prompts are gone. The `--json` contract is version 5.0.0.

Homes written by 0.0.x releases or earlier 1.0.0 dev builds are refused with `unsupported-state` and left untouched. To upgrade, finish the old tickets with Git or the release that made them, then point `OUTPOST_HOME` at a new directory, or move `~/.outpost` aside, and register your repositories again with `outpost repo add`.

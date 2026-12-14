---
"@abijith-suresh/outpost": major
---

Outpost 1.0 manages repositories by remote URL and has one command per step of the ticket loop: `repo add`, `create`, `status`, `list` and `remove`.

Commands from 0.0.x and earlier dev builds changed:

- `create <ticket> --repo <id>` replaces `new`, the old `create` and its interactive prompt.
- `status <ticket>` replaces `workspace show` and `workspace resume`. `list` and `remove` replace `workspace list` and `workspace remove`.
- `repo add` registers a URL instead of cloning. `repo set` replaces `repo tag`.
- `init`, `repo fetch`, `repo show`, `repo restore`, `repo register` (existing local clones), `--reuse-branch` and every interactive prompt are removed. Outpost never prompts; the agent skill asks the user.
- The `--json` contract is version 5.0.0 with new error reasons and schemas.

Homes written by 0.0.x or by earlier 1.0.0 dev builds are refused with `unsupported-state` and left untouched. To upgrade, keep the old home and finish its tickets with Git or the release that made them. Then point `OUTPOST_HOME` at a new directory, or move `~/.outpost` aside, and register your repositories again with `outpost repo add`.

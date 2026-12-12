---
"@abijith-suresh/outpost": major
---

Outpost now manages repositories by remote only and has one command per step of the ticket loop.

- `outpost create <ticket> --repo <id>` replaces `new` and the old `create`. It fetches the latest base of every repository before changing anything. A failed fetch is an error; `--offline` uses cached bases. Branches default to `feat/<ticket>`, with `--type`, `--branch` and `--base` overrides. Existing branches are never reused, so `--reuse-branch` is gone.
- `outpost status <ticket>` replaces `workspace show` and `workspace resume`. `outpost list` and `outpost remove` replace `workspace list` and `workspace remove`.
- `repo add` takes a remote URL, or a clone path whose remote URL is read. It never clones or fetches; the first create sets up a bare store per repository. `repo set` replaces `repo tag` and also sets the default base. Borrowed clones (`repo register`), `repo fetch`, `repo show`, `repo restore`, `init` and the interactive selectors are removed.
- `remove` refuses uncommitted, untracked and ignored files unless `--force` is passed. A detached or switched checkout, a locked or foreign worktree and a store whose registration or origin no longer matches the ticket block every member, even with `--force`. Everything is checked again after fetching. A ticket branch is deleted only when its tip is in the commit just fetched for its base, or approved with `--discard-branch <repo>=<tip>`; other branches are kept and recorded.
- Local `file://` remotes are identified by canonical path, so an alias cannot register the same repository twice.
- The manager follows the same model and no longer removes workspaces.
- The JSON contract is version 5.0.0, with new error reasons and schemas.

State formats changed to config v4, registry v5 and ticket records v9. Outpost refuses earlier homes and leaves them untouched. To upgrade, keep the old home (finish its tickets with Git or the earlier release), point `OUTPOST_HOME` at a new directory or move `~/.outpost` aside, and register repositories again with `outpost repo add`.

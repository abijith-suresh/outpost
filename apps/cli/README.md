# Outpost

Give your coding agent one folder per ticket, even when the change spans several Git repositories.

> Create a workspace for TCK-1234 using pricing-service and user-service. Tell me which folder to open.

Open **TCK-1234** in your editor. Inside, each service has its own Git worktree on
`feat/TCK-1234`. A shared `AGENTS.md` explains the layout. Your existing checkouts
stay on their current branches.

## Get started

Install Node.js 24.19.0 or later and Git 2.31 or later. Use the dev build for
this workflow. Older releases on `latest` use a different workspace format.

```sh
npm install -g @abijith-suresh/outpost@dev
```

If PowerShell blocks script shims, use `npm.cmd` and `outpost.cmd`.

Give your agent the example above with your ticket and repository names. On the
first request, add this instruction.

> Read the skill at the path returned by `outpost skill path --json`. Check for
> an existing ticket first. Ask me for any missing repository URLs.

You can also register repositories in the local manager with `outpost ui --open`. It
opens your browser and returns; `outpost ui stop` stops the manager.
Outpost saves each remote URL and fetches the base branch when you create a
workspace. It shares one local Git store per repository across tickets. It never pushes.

If you used an older build and see `unsupported-state`, keep the old folder.
Set `OUTPOST_HOME` to a fresh directory and register your repositories there.

For a reusable copy, `outpost skill export <directory>` creates an `outpost`
folder inside your agent’s skills directory. It refuses to overwrite a copy.
The installed skill follows CLI upgrades automatically. Exported copies do not.

[Agent skill](https://github.com/abijith-suresh/outpost/blob/main/apps/cli/skills/outpost/SKILL.md) · [Command reference](https://github.com/abijith-suresh/outpost/blob/main/apps/cli/skills/outpost/references/commands.md) · [Storage and recovery](https://github.com/abijith-suresh/outpost/blob/main/apps/cli/workspaces.md) · [Contributing](https://github.com/abijith-suresh/outpost/blob/main/CONTRIBUTING.md)

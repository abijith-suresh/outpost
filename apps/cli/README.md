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

On first run, it offers to install the agent skill (or run `outpost skill install`). Update with `outpost update`.

If PowerShell blocks script shims, use `npm.cmd` and `outpost.cmd`.

Give your agent the example above with your ticket and repository names. With
the agent skill installed, your agent already knows the workflow: it checks
for an existing ticket first and asks you for any missing repository URLs.
Check the installed copy any time with `outpost skill status`.

You can also register repositories in the local manager with `outpost ui --open`. It
opens your browser and returns; `outpost ui stop` stops the manager.
Outpost saves each remote URL and fetches the base branch when you create a
workspace. It shares one local Git store per repository across tickets. It never pushes.

If you used an older build and see `unsupported-state`, keep the old folder.
Set `OUTPOST_HOME` to a fresh directory and register your repositories there.

For a reusable copy, `outpost skill export <directory>` creates an `outpost`
folder inside your agent’s skills directory. It refuses to overwrite a copy.
`outpost update` refreshes the installed skill to match the new CLI version;
exported copies do not follow upgrades. Remove the installed skill with
`outpost skill remove`.

[Agent skill](https://github.com/abijith-suresh/outpost/blob/main/apps/cli/skills/outpost/SKILL.md) · [Command reference](https://github.com/abijith-suresh/outpost/blob/main/apps/cli/skills/outpost/references/commands.md) · [Storage and recovery](https://github.com/abijith-suresh/outpost/blob/main/apps/cli/workspaces.md) · [Contributing](https://github.com/abijith-suresh/outpost/blob/main/CONTRIBUTING.md)

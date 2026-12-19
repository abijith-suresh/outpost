# Outpost

Create a ticket folder with a separate Git worktree and branch for each
repository. Your existing checkouts stay in place.

## Install or update

Use Node.js 24.19.0 or later and Git. Run both commands again to update.

```sh
npm install -g @abijith-suresh/outpost
npx skills add abijith-suresh/outpost
```

Ask your coding agent to create a ticket and give it the remote URLs or
clone paths for new repositories.

> Create TCK-1234 for pricing-service and user-service. Tell me which folder to open.

Open the reported folder in your editor. To manage repositories and tickets
in your browser, run `outpost ui --open`.

[Local daemon and sandbox permissions](https://github.com/abijith-suresh/outpost#local-daemon) · [Commands](https://github.com/abijith-suresh/outpost/blob/main/apps/cli/skills/outpost/references/commands.md) · [Storage and recovery](https://github.com/abijith-suresh/outpost/blob/main/apps/cli/workspaces.md)

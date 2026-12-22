# Outpost

Outpost creates one folder per ticket, with a new Git branch and worktree
for each repository. Your existing checkouts stay on their current branches.

## Install or update

Use Node.js 24.19.0+ and Git 2.36+. Run both commands again to update.

```sh
npm install -g @abijith-suresh/outpost
npx skills add abijith-suresh/outpost
```

Ask your coding agent to create a workspace for a ticket and give it the
remote URLs or clone paths for new repositories.

> Create TCK-1234 for pricing-service and user-service. Tell me which folder to open.

Open the reported folder in your editor. To manage repositories and
workspaces in your browser, run `outpost ui`.

[Background process and sandbox permissions](https://github.com/abijith-suresh/outpost#background-process) · [Commands](https://github.com/abijith-suresh/outpost/blob/main/apps/cli/skills/outpost/references/commands.md) · [Storage and recovery](https://github.com/abijith-suresh/outpost/blob/main/apps/cli/workspaces.md)

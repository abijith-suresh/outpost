# Outpost

Outpost creates one folder per ticket, with a new Git branch and worktree
for each repository. Your existing checkouts stay on their current branches.

## Install or update

Use Node.js 24.19.0+ and Git 2.36+. Run both commands to install the CLI
and agent skill. Repeat them to update.

```sh
npm install -g @abijith-suresh/outpost
npx skills add abijith-suresh/outpost
```

Ask your coding agent to create a workspace for a ticket.

> Create TCK-1234 for pricing-service and user-service. Tell me which folder to open.

Give the agent a remote URL or clone path for each new repository. Open the
folder it reports. Each service is on `feat/TCK-1234`. A shared `AGENTS.md`
lists the worktrees. Outpost never pushes.

## Background process

The first command that needs Git or Outpost data starts Outpost in the
background. The CLI and browser share it, one per `OUTPOST_HOME` (default
`~/.outpost`). It listens only on `127.0.0.1` and stops after 30 idle minutes.

- `outpost ui` opens the manager in your browser. Add repositories, create,
  check and remove workspaces, and change settings there. Each private link
  works once, within five minutes. The browser then stays signed in, across
  reloads and new tabs, until Outpost stops.
- `outpost ui --print` prints the link instead. Run in a terminal, `outpost ui`
  also prints it when it can't open a browser. Keep the link out of logs and chat. On a
  computer shared with other users, use `--print` and open the link yourself:
  while Outpost opens a browser, they could briefly see the link in the process
  list.
- `outpost daemon status` checks Outpost without starting it.
- `outpost daemon stop` lets active work finish, then stops Outpost and ends
  manager sessions.
- In CI or a sandbox, run `outpost daemon run` in the foreground and issue commands from another process. A sandbox that blocks loopback networking needs permission to allow it, even in foreground mode.

[Agent skill](apps/cli/skills/outpost/SKILL.md) · [Commands](apps/cli/skills/outpost/references/commands.md) · [Storage and recovery](apps/cli/workspaces.md) · [Contributing](CONTRIBUTING.md)

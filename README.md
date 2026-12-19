# Outpost

Outpost creates one folder per ticket, with a new Git branch and worktree
for each repository. Your existing checkouts stay on their current branches.

## Install or update

With Node.js 24.19.0 or later and Git installed, run both commands.
Repeat them to update the CLI and agent skill.

```sh
npm install -g @abijith-suresh/outpost
npx skills add abijith-suresh/outpost
```

Ask your coding agent to create a ticket.

> Create TCK-1234 for pricing-service and user-service. Tell me which folder to open.

Give the agent a remote URL or clone path for each new repository. Open the
folder it reports. Each service is on `feat/TCK-1234`. A shared `AGENTS.md`
lists the worktrees. Outpost never pushes.

## Local daemon

The first command that needs Git or Outpost data starts a background process.
The CLI and browser share one daemon per `OUTPOST_HOME` (default `~/.outpost`).
It listens only on `127.0.0.1` and exits after 30 idle minutes.

- `outpost ui --open` opens the manager to register repositories, create and check tickets, or change settings.
- `outpost daemon status` checks the daemon without starting it.
- `outpost daemon stop` lets active work finish before exiting.
- In CI or a sandbox, run `outpost daemon run` in the foreground and issue commands from another process. A sandbox that blocks loopback networking needs permission to allow it, even in foreground mode.

[Agent skill](apps/cli/skills/outpost/SKILL.md) · [Commands](apps/cli/skills/outpost/references/commands.md) · [Storage and recovery](apps/cli/workspaces.md) · [Contributing](CONTRIBUTING.md)

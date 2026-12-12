# Outpost

Outpost creates a local workspace for a ticket across Git repositories. Each
repository gets a worktree and ticket branch, and the workspace includes a
generated `AGENTS.md` with the layout. Developers and coding agents can resume
the same workspace by ticket.

## Install

Use Node.js 24.19.0 or newer and system Git on your PATH.

Until `1.0.0` is published to `latest`, install `@dev`. The Quick start and
manager workflows below require `@dev` (or `1.0.0+`); pre-1.0 (`0.0.x`) builds on
`latest` predate `outpost new` and `outpost manage`.

```sh
npm install -g @abijith-suresh/outpost@dev
```

On Windows PowerShell, use `npm.cmd` and `outpost.cmd` if execution policy
blocks `.ps1` shims:

```powershell
npm.cmd install -g @abijith-suresh/outpost@dev
```

## Quick start

Import local clones that have remotes. Use the repository IDs from
`outpost repo list` in place of `api-id` and `web-id`.

```sh
outpost init
outpost repo add ./api
outpost repo add ./web
outpost repo list
outpost new PROJ-123 --repo api-id --repo web-id
outpost workspace resume PROJ-123
```

Run `outpost manage` to start the optional local manager in the foreground.
Use `--open` to open its pairing link in your browser.

See [CLI usage](apps/cli/README.md) for commands and safety rules, and
[Contributing](CONTRIBUTING.md) for development and releases.

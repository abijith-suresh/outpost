# Outpost

Outpost creates a local folder for a ticket across Git repositories. Each
repository gets a new ticket branch and worktree from its freshly fetched base,
and the folder includes a generated `AGENTS.md` with the layout. Coding agents
drive it through a bundled skill; you open the folder.

## Install

Use Node.js 24.19.0 or newer and system Git on your PATH.

Until `1.0.0` is published to `latest`, install `@dev`. The Quick start and
manager workflows below require `@dev` (or `1.0.0+`); pre-1.0 (`0.0.x`) builds on
`latest` use an older command set and state format.

```sh
npm install -g @abijith-suresh/outpost@dev
```

On Windows PowerShell, use `npm.cmd` and `outpost.cmd` if execution policy
blocks `.ps1` shims:

```powershell
npm.cmd install -g @abijith-suresh/outpost@dev
```

## Quick start

Register repositories by remote URL, or by a local clone whose remote is read.
Registration never clones or fetches.

```sh
outpost repo add git@github.com:acme/pricing-service.git
outpost repo add ~/code/user-service
outpost create TCK-1234 --repo pricing-service --repo user-service
outpost status TCK-1234
outpost remove TCK-1234 --dry-run
```

Run `outpost manage` to start the optional local manager in the foreground.
Use `--open` to open its pairing link in your browser.

See [CLI usage](apps/cli/README.md) for commands and safety rules, and
[Contributing](CONTRIBUTING.md) for development and releases.

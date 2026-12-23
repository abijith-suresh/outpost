# Contributing

## Build and run

Use system Git, [mise](https://mise.jdx.dev/) and the root npm lockfile.
From the repository root in a POSIX shell, try the CLI with a disposable home.

```sh
mise install
mise exec -- npm ci
mise exec -- npm run build -w @abijith-suresh/outpost
export OUTPOST_HOME="$(mktemp -d)"
mise exec -- node apps/cli/dist/cli.js list
mise exec -- node apps/cli/dist/cli.js daemon stop
```

Use temporary Git repositories for manual tests. The [workspace guide](apps/cli/workspaces.md)
covers storage and recovery. If mise is active in your shell, omit `mise exec --`.

## Add a command

The CLI and browser share one API. For a new operation, make three entries
under [apps/cli/src](apps/cli/src).

1. Define the input and result in [protocol.ts](apps/cli/src/protocol.ts).
   Keep the contract free of runtime dependencies.
2. In [client/commands.ts](apps/cli/src/client/commands.ts), register the syntax,
   map arguments to input and render the result. Keep Effect and domain imports
   out of the client. [client/cli.ts](apps/cli/src/client/cli.ts) handles JSON and exits.
3. Register the input schema, handler, mutation flag and browser access in
   [daemon/operations.ts](apps/cli/src/daemon/operations.ts). Put domain logic in
   [domain/](apps/cli/src/domain). Only the daemon runs it.
   A handler that writes starts with `loadForMutation`, which also takes the lock
   other processes respect.

Test through the CLI or HTTP with a real daemon and Git. When user-facing
behavior or wording changes, update the CLI, manager,
[skill](apps/cli/skills/outpost/SKILL.md), [website](apps/website) and docs
together in the same PR, with the same terms. Run
`npm run docs:generate -w @abijith-suresh/outpost` and commit the generated
[command reference](apps/cli/skills/outpost/references/commands.md).

The CLI build bundles the client, daemon and [Solid manager](apps/manager).
The manager and [Astro website](apps/website) share [design tokens and fonts](packages/design).

## Checks

| Command | Purpose |
| --- | --- |
| `npm run verify` | Check formatting, lint, types, tests, generated docs and the website build. The pre-push hook runs it. |
| `npm test` | Run workspace tests. |
| `npm run pack:check` | Pack and install the CLI in a temporary prefix and exercise the manager. Run it before opening a PR. Install Chromium first with `npm exec -- playwright install chromium`. Windows uses the installed Edge instead. |
| `npm run test:platform` | Run what CI checks on Windows and macOS: the CLI tests, then `pack:check`. |
| `npm run build` | Build all workspaces. |
| `npm run dev -w outpost-website` | Run the site locally. |

A lock prevents concurrent local checks from interfering. Set
`OUTPOST_NO_TEST_LOCK=1` to bypass it.

On native Windows, test accepted and refused paths, including spaces,
Unicode and junctions. Check both literal and canonical paths against
[Git path limits](apps/cli/src/domain/windows-git-path.ts). Run `pack:check` in
PowerShell with `npm.cmd` if script shims are blocked.

## Pull requests and releases

Use `feat/`, `fix/`, `refactor/`, `chore/` or `docs/` branches and Conventional Commits.
Keep PR titles within 72 characters, with no trailing period. Include a
Summary and `Closes #<number>`. Add Evidence for checks only a human can
make and Merge Danger for irreversible or wide-reaching changes. CI records tests.
Keep Git hooks enabled and omit AI attribution.

Run `npx changeset` for releasable changes to `@abijith-suresh/outpost`,
including the shipped skill and bundled manager. Choose the semver bump and
describe the change for users. See [the file patterns](.changeset/config.json).

Pending changesets on `main` drive dev builds. The publish workflow tags them
`dev` when `NPM_PUBLISH_DEV` is true. Merging the Changesets version PR
publishes the stable package to `latest`.

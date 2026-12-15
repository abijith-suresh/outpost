# Contributing

## Setup

Use [mise](https://mise.jdx.dev/) and system Git. `mise.toml` pins Node 26 and npm
12 for development. The published CLI supports Node 24.19.0 and newer.

```sh
mise install
mise exec -- npm ci
mise exec -- npm run verify
```

If mise is activated in your shell, drop the `mise exec --` prefix. Use the
root npm lockfile for all workspaces.

## Layout

| Path | What it is |
| --- | --- |
| `apps/cli` | TypeScript and Effect CLI, tests and shipped guidance. The only published package, `@abijith-suresh/outpost`. |
| `apps/manager` | Private Solid/Vite manager. The CLI build bundles its production assets. |
| `apps/website` | Private Astro site deployed to Vercel (previews on every PR). |

Use relative `.js` import specifiers for ESM. Model fallible command work with
Effect and use typed errors. Keep Git and filesystem behavior covered by tests.

## Commands

Run these from the repository root.

| Command | What it does |
| --- | --- |
| `npm run verify` | Checks formatting, lint, and all workspaces. Run it before pushing. |
| `npm run build` | Builds the CLI, bundled manager and website. |
| `npm run typecheck` | Typechecks the workspaces. |
| `npm test` | Runs the workspace tests. CLI tests use Vitest and temporary Git fixtures. |
| `npm run test:smoke` | Builds, packs and installs the CLI in a temporary prefix, then checks the installed package. |
| `npm run format`, `npm run lint:fix` | Applies Biome formatting or lint fixes. |
| `npm run dev -w outpost-website` | Starts the Astro dev server. |

Local builds, verification, typechecks, tests and installed smoke share a
per-user lock so parallel agents take turns. CLI tests run one file at a time.
Local TypeScript 7 checks and native build and lint tools use at most four
workers per pool. CI uses the tools' defaults and skips the lock. Set
`OUTPOST_NO_TEST_LOCK=1` to bypass the lock locally.

## Branches and pull requests

Use `feat/`, `fix/`, `chore/` or `docs/` branch prefixes and Conventional
Commits. Use a Conventional Commit PR title of at most 72 characters without
a trailing period. Keep PR bodies short: a `## Summary`, `## Evidence` only when
a human must check something CI cannot, `## Merge Danger` only for a one-way
door or wide blast radius, then `Closes #<number>`. No Testing section; CI
records test results.

Husky runs lint-staged on commit, commitlint on the commit message and verification
before push. Never bypass hooks with `--no-verify`. Leave AI attribution out of
commits, PRs and issues.

## CI

The `changes` job classifies changed paths. CLI checks run for CLI-relevant
changes, including the bundled manager, its design tokens and shared build tooling. Website checks
run for website-relevant changes. The `cli-minimum-runtime` job installs the
packed CLI with npm 11 on Node 24.19.0 and runs the installed checks. The
`changeset` job runs the shared changeset action from `abijith-suresh/workflows`.

Branch protection requires `gate` and `pr-title`. The `gate` job rolls up the
CI results and accepts jobs skipped because their paths did not change.
Pin reusable workflows and external actions to full commit SHAs with the
release tag as a comment.

## Releases

Run `npx changeset` for every PR that changes releasable CLI code. Choose patch,
minor or major by semver. `changedFilePatterns` in `.changeset/config.json`
decides which files count, including the bundled manager and design tokens.
Tests, READMEs and website changes need none, and neither do Dependabot PRs.
Shipped skills and man pages count. When a
counted change ships nothing to users, add an empty changeset with
`npx changeset --empty`.

### Dev builds

Pushes to `main` with pending CLI changesets build and test the CLI at
`<pending version>-dev.<YYYYMMDD UTC>.<run_number>`. Publish uploads the tarball
under `dev` when `NPM_PUBLISH_DEV` is `true`. You can also run Publish manually
on `main` to build dev. Install with `npm i -g @abijith-suresh/outpost@dev`.

A failed dev build opens or updates the single "Dev build is failing on main"
issue, assigned to the owner, and the next successful built run comments on
and closes it; a successful run that builds nothing (no pending changeset, or
`NPM_PUBLISH_DEV` is not `true`) and a cancelled or skipped run neither open
nor close it. Merges that land close together produce one dev build of the
newest commit: the `dev-build` concurrency group has no queue, so a newer
push replaces a waiting dev run while a running build is never cancelled, and
the stable release job keeps its own queued `publish` group so it still runs
for every push.

### Stable releases

Changesets opens or updates the "Version Packages" PR titled
`chore: version packages` with the version bump and CLI changelog. Merging it
publishes to `latest` through npm trusted publishing and creates the git tag
and GitHub Release. The changeset for the first stable release, 1.0.0, is
already pending.

### One-time npm setup for the owner

1. Open the existing `@abijith-suresh/outpost` package settings on npmjs.com.
2. Configure the GitHub Actions trusted publisher for owner `abijith-suresh`,
   repository `outpost` and workflow `publish.yml`. Leave the environment
   blank and allow `npm publish`. See [#181](https://github.com/abijith-suresh/outpost/issues/181).
3. Set the GitHub Actions repository variable `NPM_PUBLISH_DEV` to `true`.
4. Run Publish on `main`. Check the dev build's provenance on npm and confirm
   the tag with `npm view @abijith-suresh/outpost dist-tags`.

## Local testing

Build the CLI and invoke it directly from the root.

```sh
npm run build -w @abijith-suresh/outpost
node apps/cli/dist/cli.js --version
```

Use a disposable `OUTPOST_HOME` and temporary Git clones for manual lifecycle
checks. For the packed CLI and bundled manager check, install Chromium once with
`npm exec -- playwright install chromium`, then run `npm run test:smoke`.
npm 12 ships the man page in the package but no longer links it into the
global `man` directory; npm 11 still does.

On Windows, run the installed smoke in native PowerShell. Use `npm.cmd` and
`outpost.cmd` when execution policy blocks the PowerShell shims. Keep generated
CLI assets LF as specified by `.gitattributes`. The build checks their exact
bytes for installed integrity.

### Windows Git path budgets

- Managed Git directories and checkout `.git` paths have 220 UTF-8 bytes.
  Git's explicit `GIT_DIR` guard reserves 40 bytes from its 260-byte limit.
- Process working directories have 258 UTF-16 code units. Win32 needs room for
  a trailing separator and NUL.
- Linked worktree admin directories have 243 UTF-16 code units. Git can read
  `/config.worktree` before loading `core.longpaths`, so reserve 17 units for
  that suffix and NUL.

Test both accepted and refused paths in native Windows, including spaces,
Unicode and junctions. Outpost checks the path passed to Git and its canonical
form before mutation.

## Documentation

Keep the [project](README.md) and [npm](apps/cli/README.md) introductions focused
on the ticket, setup and agent handoff. Update the [skill](apps/cli/skills/outpost/SKILL.md)
when decisions change and the [workspace guide](apps/cli/workspaces.md) for storage
and recovery rules. Update [the agent brief](AGENTS.md) when the project promise or a
non-negotiable changes. Keep contributor workflow details here. When editing
the command registry or result schemas, run
`npm run docs:generate -w @abijith-suresh/outpost` and commit the generated
reference, man page, schemas and digest map together.

The command registry is the source of truth. The CLI build regenerates the
command reference and man page from it before packaging. It also checks the
generated schemas, their index and the digest map, and fails rather than repairing
them. `docs:check` and tests do not compare prose.
Handwritten READMEs and guides are maintained by hand and are not tested.

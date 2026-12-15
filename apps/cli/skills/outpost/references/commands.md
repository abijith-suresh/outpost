# Command reference

Generated from the command registry. Edit the registry, then run `npm run docs:generate`.

Input schemas describe normalized `{ arguments, options }`; named values are arrays.
Help, version and the ui commands remain text. Other listed commands support opt-in `--json`.

## create

```text
Usage:
  outpost create <ticket> [--repo <id> ...] [--tag <tag> ...] [--type <type>] [--branch <name>] [--base <branch>] [--offline] [--dry-run] [--json]

Create a ticket folder with one new branch and worktree per repository, from freshly fetched bases

  mutation: true
  network: fetch
  json output: yes
  dry-run: yes

Arguments:
  <ticket>  Ticket identifier, also the folder name (required)

Options:
  --repo <id>  Repository id (repeatable)
  --tag <tag>  Select repositories carrying every tag, filtering --repo (repeatable)
  --type <type>  Branch prefix for <type>/<ticket> (default feat)
  --branch <name>  Exact name for the new branch instead of <type>/<ticket>
  --base <branch>  Base branch for every member (default: repo setting, else remote HEAD)
  --offline  Use cached remote-tracking bases only; fail if a base is not cached
  --dry-run  Report what would happen without network access or writes
  --json  Output as JSON
```

Network: fetch.
Side effects: repository-stores, remote-tracking-refs, local-branches, worktrees, workspace-metadata.

## status

```text
Usage:
  outpost status <ticket> [--json]

Report each member's path, branch, base, HEAD, changes and blockers

  mutation: false
  network: none
  json output: yes

Arguments:
  <ticket>  Ticket identifier (required)

Options:
  --json  Output as JSON
```

Network: none.
Side effects: none.

## list

```text
Usage:
  outpost list [--json]

List recorded workspaces without running Git

  mutation: false
  network: none
  json output: yes

Options:
  --json  Output as JSON
```

Network: none.
Side effects: none.

## remove

```text
Usage:
  outpost remove <ticket> [--force] [--discard-branch <repo=commit> ...] [--offline] [--dry-run] [--json]

Remove a ticket's worktrees and folder; delete branches only when merged into a freshly fetched base or approved

  mutation: true
  network: fetch
  json output: yes
  dry-run: yes

Arguments:
  <ticket>  Ticket identifier (required)

Options:
  --force  Discard uncommitted, untracked and ignored files and a modified AGENTS.md
  --discard-branch <repo=commit>  Delete this member's unmerged branch only while it is at this exact tip (repeatable)
  --offline  Do not fetch; keep every branch that is not explicitly discarded
  --dry-run  Report what would happen without network access or writes
  --json  Output as JSON
```

Network: fetch.
Side effects: worktrees, local-branches, remote-tracking-refs, workspace-metadata.

## repo add

```text
Usage:
  outpost repo add <source> [--id <id>] [--remote <name>] [--base <branch>] [--tag <tag> ...] [--dry-run] [--json]

Register a repository by remote URL, or by a local clone whose remote URL is read; never clones or fetches, and checks that a --base exists on the remote

  mutation: true
  network: verify
  json output: yes
  dry-run: yes

Arguments:
  <source>  https, ssh or file:// URL, or an existing clone path (required)

Options:
  --id <id>  Repository id (default: lowercase name from the URL)
  --remote <name>  Remote to read when the clone has several
  --base <branch>  Default base branch; must exist on the remote (default: follow the remote HEAD)
  --tag <tag>  Tag (repeatable)
  --dry-run  Report what would happen without network access or writes
  --json  Output as JSON
```

Network: verify.
Side effects: registry.

## repo list

```text
Usage:
  outpost repo list [--tag <tag> ...] [--json]

List registered repositories

  mutation: false
  network: none
  json output: yes

Options:
  --tag <tag>  Only repositories carrying every tag (repeatable)
  --json  Output as JSON
```

Network: none.
Side effects: none.

## repo set

```text
Usage:
  outpost repo set <id> [--base <branch>] [--clear-base] [--add-tag <tag> ...] [--remove-tag <tag> ...] [--json]

Change a repository's default base or tags for future workspaces

  mutation: true
  network: verify
  json output: yes

Arguments:
  <id>  Repository id (required)

Options:
  --base <branch>  Default base branch; a new one must exist on the remote
  --clear-base  Follow the remote HEAD again
  --add-tag <tag>  Tag to add (repeatable)
  --remove-tag <tag>  Tag to remove (repeatable)
  --json  Output as JSON
```

Network: verify.
Side effects: registry.

## repo remove

```text
Usage:
  outpost repo remove <id> [--dry-run] [--json]

Unregister an unused repository; its store, branches and objects are kept

  mutation: true
  network: none
  json output: yes
  dry-run: yes

Arguments:
  <id>  Repository id (required)

Options:
  --dry-run  Report what would happen without network access or writes
  --json  Output as JSON
```

Network: none.
Side effects: registry.

## config show

```text
Usage:
  outpost config show [--json]

Show configuration and state file paths

  mutation: false
  network: none
  json output: yes

Options:
  --json  Output as JSON
```

Network: none.
Side effects: none.

## config set

```text
Usage:
  outpost config set <key> <value> [--json]

Set worktreesRoot for future workspaces; existing workspaces stay where they are

  mutation: true
  network: none
  json output: yes

Arguments:
  <key>  worktreesRoot (required)
  <value>  Absolute directory path (required)

Options:
  --json  Output as JSON
```

Network: none.
Side effects: configuration.

## guidance preview

```text
Usage:
  outpost guidance preview <ticket> [--repo <id> ...] [--tag <tag> ...] [--type <type>] [--branch <name>] [--base <branch>] [--json]

Render the workspace AGENTS.md a create would write, without writing

  mutation: false
  network: none
  json output: yes

Arguments:
  <ticket>  Ticket identifier (required)

Options:
  --repo <id>  Repository id (repeatable)
  --tag <tag>  Select repositories carrying every tag, filtering --repo (repeatable)
  --type <type>  Branch prefix for <type>/<ticket> (default feat)
  --branch <name>  Exact name for the new branch instead of <type>/<ticket>
  --base <branch>  Base branch for every member (default: repo setting, else remote HEAD)
  --json  Output as JSON
```

Network: none.
Side effects: none.

## guidance set

```text
Usage:
  outpost guidance set <file> [--json]

Read extra AGENTS.md instructions for future workspaces from a UTF-8 file

  mutation: true
  network: none
  json output: yes

Arguments:
  <file>  UTF-8 file, at most 65536 bytes (required)

Options:
  --json  Output as JSON
```

Network: none.
Side effects: configuration.

## guidance clear

```text
Usage:
  outpost guidance clear [--json]

Clear extra instructions for future workspaces

  mutation: true
  network: none
  json output: yes

Options:
  --json  Output as JSON
```

Network: none.
Side effects: configuration.

## doctor

```text
Usage:
  outpost doctor [--json]

Report Git, state, repository store and workspace record health

  mutation: false
  network: none
  json output: yes

Options:
  --json  Output as JSON
```

Network: none.
Side effects: none.

## docs

```text
Usage:
  outpost docs [<topic>] [--json]

Read bundled offline guidance

  mutation: false
  network: none
  execution: cold
  json output: yes

Arguments:
  <topic>  overview, commands, recovery or schemas

Options:
  --json  Output as JSON
```

Network: none.
Side effects: none.

## skill show

```text
Usage:
  outpost skill show [--json]

Read the bundled Outpost agent skill

  mutation: false
  network: none
  execution: cold
  json output: yes

Options:
  --json  Output as JSON
```

Network: none.
Side effects: none.

## skill path

```text
Usage:
  outpost skill path [--json]

Locate installed skill, reference, man and schema assets

  mutation: false
  network: none
  execution: cold
  json output: yes

Options:
  --json  Output as JSON
```

Network: none.
Side effects: none.

## skill export

```text
Usage:
  outpost skill export <directory> [--json]

Copy the skill to a new outpost folder in a directory, without overwriting

  mutation: true
  network: none
  execution: cold
  json output: yes

Arguments:
  <directory>  Parent directory for a new outpost skill folder (required)

Options:
  --json  Output as JSON
```

Network: none.
Side effects: exported-guidance.

## skill install

```text
Usage:
  outpost skill install [--json]

Install the bundled agent skill for the agents you pick

  mutation: true
  network: fetch
  execution: cold
  json output: yes

Options:
  --json  Output as JSON
```

Network: fetch.
Side effects: configuration, user-agent-skill.

## skill remove

```text
Usage:
  outpost skill remove [--json]

Remove the installed agent skill for the agents you picked

  mutation: true
  network: fetch
  execution: cold
  json output: yes

Options:
  --json  Output as JSON
```

Network: fetch.
Side effects: configuration, user-agent-skill.

## skill status

```text
Usage:
  outpost skill status [--json]

Report whether the agent skill is installed and the stored choice

  mutation: false
  network: none
  execution: cold
  json output: yes

Options:
  --json  Output as JSON
```

Network: none.
Side effects: none.

## update

```text
Usage:
  outpost update [--channel <channel>] [--check] [--json]

Update the global npm installation, stopping the manager UI first

  mutation: true
  network: fetch
  execution: cold
  json output: yes

Options:
  --channel <channel>  Update channel (default: inferred from the installed version)
  --check  Only report the available update; change nothing
  --json  Output as JSON
```

Network: fetch.
Side effects: stops-loopback-manager, global-package.

## describe

```text
Usage:
  outpost describe [<command> ...] [--json]

Show machine-readable command specifications

  mutation: false
  network: none
  execution: cold
  json output: yes

Arguments:
  <command>  Command path to describe (repeatable)

Options:
  --json  Output as JSON
```

Network: none.
Side effects: none.

## help

```text
Usage:
  outpost help [<command> ...]

Show this help output

  mutation: false
  network: none
  execution: cold

Arguments:
  <command>  Command path to show help for (repeatable)
```

Network: none.
Side effects: none.

## ui

```text
Usage:
  outpost ui [--port <port>] [--open]

Start or reconnect to the local manager UI for humans, give a one-time private link, then return

  mutation: false
  network: none
  execution: cold

Options:
  --port <port>  Loopback port for a new UI (0 chooses an available port)
  --open  Open the link in your browser instead of printing it
```

Network: none.
Side effects: on-demand-loopback-manager.

## ui stop

```text
Usage:
  outpost ui stop

Stop the local manager UI after its active action finishes

  mutation: false
  network: none
  execution: cold
```

Network: none.
Side effects: stops-loopback-manager.

## Exit and recovery contract

Success uses stdout and exit 0. A not-ready `status`, a blocked or partial `remove`, an unhealthy `doctor` and a refused or failed `update` use stdout with `ok: false`, `data` and exit 1 (`update --check` still exits 0 unless the lookup fails, and a failed skill refresh after a successful update is a warning with exit 0). Errors without results use stderr and exit 1, with `code`, `reason`, `retryable` and `action`. See [recovery](recovery.md) before retrying.

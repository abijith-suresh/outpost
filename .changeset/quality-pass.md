---
"@abijith-suresh/outpost": patch
---

Make warm commands fast and fix contract edge cases found in a quality pass. A warm `list --json` takes about 40 ms instead of 185 ms, because the client no longer loads the Effect runtime after the background process answers. `status` inspects members a few at a time, and the store ownership check runs one Git process instead of three. The package drops source maps and internal declarations.

Fixes:

- A warm command interrupted mid-request reported the `OPERATION_FAILED` code, which is outside the error schema. It now reports the command's own failure code.
- `outpost <command> <args> --help` now shows that command's help instead of global help.
- An empty `OUTPOST_HOME` now means unset everywhere. Before, warm commands resolved it to the current directory.
- `create` refuses a repository id that would collide with the workspace `AGENTS.md` on case-insensitive file systems, such as `agents.md`, before changing anything.
- A store whose ownership marker, remote URL or `core.bare` setting is missing or repeated in its own config is refused instead of trusted on its last value.
- The manager UI stops polling after the manager stops, and tag filters match regardless of case.

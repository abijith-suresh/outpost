---
"@abijith-suresh/outpost": minor
---

Choose a repository's default base from the remote's real branches. In the manager, Add and Edit repository offer a searchable, keyboard-friendly branch list that loads on demand, can be refreshed, and has a clear "Use remote default" choice that follows the remote HEAD. `outpost repo add --base` and `outpost repo set --base` now check that a new or changed default base exists on the remote before saving, and report an unreachable remote (`fetch-failed`) apart from a missing branch (`base-missing`) without changing anything. Tag edits, `--clear-base`, registration without a base, dry runs and offline creates never contact the remote. The remote HEAD is never changed, and `create --base` still picks another base for one ticket, such as a hotfix. Command metadata reports these commands as `network: verify`, and the `--json` contract is version 6.1.0.

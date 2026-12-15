---
"@abijith-suresh/outpost": minor
---

Add `outpost skill install`, `outpost skill remove` and `outpost skill status` for the bundled agent skill. In a terminal, install delegates agent choice to the Skills CLI picker and remembers the picked agents; the choice is stored in a separate `preferences.json` so older CLIs sharing the home still work. Add a one-time first-run offer in interactive terminals (skipped for agents and scripts) and `outpost update [--channel dev|stable] [--check]` for global npm installs. `update` stops the manager UI gracefully first, verifies the newly installed binary, and refreshes an installed skill. The machine contract adds these commands.

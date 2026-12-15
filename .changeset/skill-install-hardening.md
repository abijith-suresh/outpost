---
"@abijith-suresh/outpost": minor
---

Harden `skill install` and `update`: a cancelled Skills CLI picker no longer reports success (the lock entry must actually change), picked agents are stored only when the picker changed them, non-interactive installs use a bounded agent list (universal plus the host agent) instead of bare `-y`, and a declined preference's agents are never replayed. `update` failures now report the version the installed entry actually reports (`reportedVersion`) and recovery targets it. The first-run prompt also skips more agent environments.

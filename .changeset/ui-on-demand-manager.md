---
"@abijith-suresh/outpost": minor
---

Replace the foreground `outpost manage` with `outpost ui`. It starts the local manager in the background, or reconnects to the running one, then gives back your terminal. `outpost ui` prints a private link that works once within 5 minutes. `outpost ui --open` opens your browser without printing the link. `outpost ui stop` stops the manager, and so does 30 minutes without an action. Stopping lets an active action finish instead of cancelling it. `outpost manage` now points to `outpost ui`. The machine contract is now 6.0.0.

---
"@abijith-suresh/outpost": minor
---

Serve CLI commands from the shared on-demand background process per home once a home exists, with automatic cold fallback and `OUTPOST_NO_DAEMON=1` to force cold execution. `--help`, `--version`, `ui`, `ui stop`, `describe`, guidance commands, and commands before a home exists stay cold. CLI requests carry caller `cwd`, environment, TTY info, and cancellation signals, verify the daemon's version and build identity, and count toward the 30-minute idle timer.

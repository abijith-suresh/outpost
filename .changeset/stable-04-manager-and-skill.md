---
"@abijith-suresh/outpost": major
---

**Changes since the dev builds.** The CLI and browser share one local daemon per home. Sandboxes must allow loopback access to `127.0.0.1`.

- Use `outpost ui --open` instead of `manage`, `outpost daemon stop` instead of `ui stop` and `outpost daemon run --port <port>` instead of `ui --port`. The `OUTPOST_NO_DAEMON` bypass is gone.
- Use `repo add` to register remotes and `create` for new branches. Outpost no longer borrows clones or reuses branches. This removes `repo register`, `repo restore`, `new`, `create --remote`, `--base-source` and `--reuse-branch`. Use `status` for `workspace resume`.
- The `skill` and `update` commands are gone. Install or update with `npm install -g @abijith-suresh/outpost` followed by `npx skills add abijith-suresh/outpost`.
- Use `help` and `describe` for command syntax. The `docs` command, man page and generated JSON schemas are gone. Use `error.reason` instead of `error.code`.

---
"@abijith-suresh/outpost": major
---

**Changes since the dev builds.** The CLI and browser share one local daemon per home. Sandboxes must allow loopback access to `127.0.0.1`.

- Use `outpost ui --open` instead of `manage`, `outpost daemon stop` instead of `ui stop` and `outpost daemon run --port <port>` instead of `ui --port`. The `OUTPOST_NO_DAEMON` bypass is gone.
- Replace `repo register` and `repo restore` with `repo add`, and `repo tag` with `repo set`. The `--retained` filter is gone. Unregistering still keeps the Git store.
- Replace `new` with `create` and `workspace resume` with `status`. Creation always uses managed stores and new branches. It drops `--remote`, `--base-source` and `--reuse-branch`.
- The `skill` and `update` commands are gone. Install or update with `npm install -g @abijith-suresh/outpost` followed by `npx skills add abijith-suresh/outpost`.
- Use `help` and `describe` for command syntax. The `docs` command, man page and generated JSON schemas are gone. Use `error.reason` instead of `error.code`.

---
"@abijith-suresh/outpost": major
---

**Upgrading from 0.0.x.** Use Node.js 24.19.0+ and Git 2.36+. Outpost leaves unsupported data untouched. Finish old tickets with Git or the release that created them. Set `OUTPOST_HOME` to a new directory and register your repositories again. The same steps apply to dev builds that report `unsupported-state`.

- Skip `init`. Use `create <ticket> --repo <id>` in place of `create --ticket`. The default ticket branch is `feat/<ticket>`.
- Replace `workspace list`, `workspace show` and `workspace remove` with `list`, `status` and `remove`. Use `repo list` in place of `repo show`. Creation fetches the base automatically, so `repo fetch` is gone.
- Commands no longer prompt. Use the CLI instead of importing `runCli`. JSON errors now have `reason`, `message`, `retryable` and `action`. Read the process exit status instead of `exitCode`.

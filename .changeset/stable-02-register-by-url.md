---
"@abijith-suresh/outpost": minor
---

Register repositories by URL. `outpost repo add <url>` saves an https, ssh or `file://` remote without credentials, plus an id, an optional default base and tags. Pass a clone path instead and Outpost reads its remote URL once, with `--remote` to choose between several. It never clones or fetches during registration and never uses that clone again. The first create sets up one bare store per repository, shared by every ticket. Ids and URLs that collide with another repository are refused, and local `file://` remotes are matched by their real path. `repo set` changes the default base and tags for future workspaces. `repo remove` unregisters an unused repository and keeps its store, branches and objects.

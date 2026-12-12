---
"@abijith-suresh/outpost": major
---

Read and write one workspace manifest format, version 8, for every workflow. Unversioned and version 2–7 manifests are no longer read. Outpost reports them as invalid with a diagnostic and refuses to remove, resume or recreate their tickets, or to unregister repositories they may reference. It never migrates, rewrites or deletes them.

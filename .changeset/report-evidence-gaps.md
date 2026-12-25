---
"@kube-triage/core": minor
"@kube-triage/connectors": minor
"@kube-triage/cli": minor
"@kube-triage/api": patch
---

Reports now say when ReplicaSets, PVCs, HPAs or nodes could not be listed, instead of dropping that evidence silently. Connectors can report such gaps through `CollectOptions.reportGap`, and they appear as `gaps` on the timeline.

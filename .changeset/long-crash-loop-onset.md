---
"@kube-triage/core": patch
"@kube-triage/connectors": patch
---

A rollout or deployment is no longer blamed for a crash loop that may have been running before it. Evidence about a repeatedly restarting container now carries `earliestOnset` when pod status cannot show when the failures began.

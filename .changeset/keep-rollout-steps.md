---
"@kube-triage/connectors": patch
---

Each Deployment scaling step is now its own timeline entry. Before, a later scale-down or rollback replaced the rollout it followed, so the recent-change cause could be missed.

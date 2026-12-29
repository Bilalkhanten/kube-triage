---
"@kube-triage/connectors": patch
---

Repeated Kubernetes warnings are now placed where they started (or at the start of the window), not at their latest repeat, so the change before a long-running failure is found and a later one is not blamed for it. Newer-style `series` events that are still repeating are no longer dropped.

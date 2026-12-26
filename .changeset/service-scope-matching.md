---
"@kube-triage/connectors": patch
---

Scoping to a service no longer takes in other services that share its prefix: Prometheus and Loki now match `api` and `api-*` (not `apiserver`), as the Kubernetes connector does. Firing alerts that name only other pods or workloads are left out.

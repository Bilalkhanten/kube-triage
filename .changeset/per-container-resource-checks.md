---
"@kube-triage/connectors": patch
---

The default memory and CPU throttling checks now compare each container with its own limit and report the pod's worst container. Before, a sidecar could hide a container close to its memory limit or dilute its throttling, and a container with no memory limit could be measured against another's and raise a false "running out of memory" cause.

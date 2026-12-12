# @kube-triage/connectors

Read-only connectors for [kube-triage](https://github.com/Bilalkhanten/kube-triage): Kubernetes (pods, events, workloads, claims, autoscalers, node conditions), Prometheus, Loki and GitHub deployments. Every request is a `get`, `list` or query; nothing is written to a cluster or service, and secrets are redacted before evidence leaves a connector.

Which parts have been run against real services, and which have not, is listed in the [repository README](https://github.com/Bilalkhanten/kube-triage#readme). MIT licensed.

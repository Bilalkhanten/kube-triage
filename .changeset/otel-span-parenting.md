---
"@kube-triage/core": patch
"@kube-triage/otel": patch
---

Connector spans are now children of the investigate span (the `Tracer` interface takes an optional parent), and exported spans carry the `service.name` resource attribute.

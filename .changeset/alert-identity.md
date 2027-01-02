---
"@kube-triage/connectors": patch
---

Alerts are named after the object they are about, so alerts for different Deployments are no longer
merged into one. Series of one alert keep the earliest start and the worst severity.

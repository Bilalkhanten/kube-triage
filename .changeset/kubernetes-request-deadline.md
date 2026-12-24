---
"@kube-triage/connectors": patch
---

Every Kubernetes API request now has a 30 second deadline and stops when the caller aborts. Before, a hung API server could hold an investigation for minutes per request.

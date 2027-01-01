---
"@kube-triage/core": patch
---

Redact the whole of a quoted secret. An escaped quote inside it, or a missing closing quote, no longer
leaves the rest of the value in the clear.

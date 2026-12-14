# @kube-triage/otel

Optional OpenTelemetry export for [kube-triage](https://github.com/Bilalkhanten/kube-triage)'s own tracing spans. It is off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set. Spans only carry the redacted, size-capped attributes produced by `@kube-triage/core`. MIT licensed.

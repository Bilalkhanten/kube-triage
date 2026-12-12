# @kube-triage/api

HTTP API for [kube-triage](https://github.com/Bilalkhanten/kube-triage): a Fastify server with a PostgreSQL incident store, an append-only hash-chained audit log, API-key authentication with roles, rate and concurrency limits, and retention.

It needs a PostgreSQL database and is normally run from the container image and Helm chart in the repository. See the [repository README](https://github.com/Bilalkhanten/kube-triage#api-and-dashboard) for configuration. MIT licensed.

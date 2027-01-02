<p align="center">
  <img src="assets/kube-triage.svg" alt="kube-triage: read-only incident copilot for Kubernetes and Prometheus" width="100%">
</p>

<p align="center">
  <a href="#try-it-in-60-seconds-no-cluster">Quick start</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#cli-reference">CLI</a> ·
  <a href="#mcp-server">MCP</a> ·
  <a href="#api-and-dashboard">API</a> ·
  <a href="#safety-model">Safety model</a> ·
  <a href="docs/BACKLOG.md">Backlog</a>
</p>

<p align="center">
  <a href="https://github.com/Bilalkhanten/kube-triage/actions/workflows/ci.yml"><img src="https://github.com/Bilalkhanten/kube-triage/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Bilalkhanten/kube-triage/actions/workflows/demo.yml"><img src="https://github.com/Bilalkhanten/kube-triage/actions/workflows/demo.yml/badge.svg" alt="Kind demo"></a>
  <a href="https://github.com/Bilalkhanten/kube-triage/actions/workflows/live.yml"><img src="https://github.com/Bilalkhanten/kube-triage/actions/workflows/live.yml/badge.svg" alt="Live services"></a>
  <a href="https://github.com/Bilalkhanten/kube-triage/actions/workflows/e2e.yml"><img src="https://github.com/Bilalkhanten/kube-triage/actions/workflows/e2e.yml/badge.svg" alt="Dashboard e2e"></a>
  <a href="https://github.com/Bilalkhanten/kube-triage/actions/workflows/chart.yml"><img src="https://github.com/Bilalkhanten/kube-triage/actions/workflows/chart.yml/badge.svg" alt="Helm chart"></a>
  <a href="https://github.com/Bilalkhanten/kube-triage/actions/workflows/images.yml"><img src="https://github.com/Bilalkhanten/kube-triage/actions/workflows/images.yml/badge.svg" alt="Container images"></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/TYPESCRIPT-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/NODE-22-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node 22">
  <img src="https://img.shields.io/badge/KUBERNETES-READ--ONLY-326CE5?style=for-the-badge&logo=kubernetes&logoColor=white" alt="Kubernetes read-only">
  <img src="https://img.shields.io/badge/PROMETHEUS-E6522C?style=for-the-badge&logo=prometheus&logoColor=white" alt="Prometheus">
  <img src="https://img.shields.io/badge/POSTGRESQL-16-4169E1?style=for-the-badge&logo=postgresql&logoColor=white" alt="PostgreSQL 16">
  <img src="https://img.shields.io/badge/DOCKER-2496ED?style=for-the-badge&logo=docker&logoColor=white" alt="Docker">
  <img src="https://img.shields.io/badge/HELM-0F1689?style=for-the-badge&logo=helm&logoColor=white" alt="Helm">
  <img src="https://img.shields.io/badge/GITHUB%20ACTIONS-AUTOMATED-2088FF?style=for-the-badge&logo=githubactions&logoColor=white" alt="GitHub Actions">
  <img src="https://img.shields.io/badge/CONTRIBUTORS-1-brightgreen?style=for-the-badge" alt="Contributors 1">
</p>

<p align="center">
  <img src="https://img.shields.io/github/last-commit/Bilalkhanten/kube-triage?style=flat-square" alt="Last commit">
  <img src="https://img.shields.io/github/commit-activity/m/Bilalkhanten/kube-triage?style=flat-square" alt="Commit activity">
  <img src="https://img.shields.io/github/license/Bilalkhanten/kube-triage?style=flat-square" alt="License">
  <img src="https://img.shields.io/github/repo-size/Bilalkhanten/kube-triage?style=flat-square" alt="Repo size">
  <img src="https://img.shields.io/github/created-at/Bilalkhanten/kube-triage?style=flat-square" alt="Created at">
  <img src="https://img.shields.io/github/stars/Bilalkhanten/kube-triage?style=flat-square" alt="Stars">
  <img src="https://img.shields.io/github/languages/top/Bilalkhanten/kube-triage?style=flat-square" alt="Top language">
  <img src="https://img.shields.io/github/issues/Bilalkhanten/kube-triage?style=flat-square" alt="Open issues">
</p>

---

Point it at a namespace (and optionally a service). It collects evidence from the cluster,
Prometheus, Loki and your deployment history, orders it into a timeline, and lists likely
causes, each one citing the evidence it is based on and pointing at a runbook. **It never changes
anything in your cluster.**

```text
 evidence in                          timeline out                       causes out
 -----------                          ------------                       ----------
 kubernetes  pods, events      -->    ordered, redacted,         -->     deterministic rules,
 prometheus  range checks              de-duplicated entries              each cites its evidence ids
 loki        error patterns            (id, source, severity,             + a runbook to read
 github      deployments                time, subject, tags)
```

## Try it in 60 seconds (no cluster)

`demo/fake-prometheus.mjs` is a small read-only Prometheus test double (GET only; anything else gets
`405`). It serves a crash-looping, throttled, memory-starved `checkout` pod in namespace `shop`, so you can run
the real CLI end to end without a cluster. Requires Node 22+ and pnpm.

```bash
git clone https://github.com/Bilalkhanten/kube-triage.git && cd kube-triage
pnpm install && pnpm build
bash demo/no-cluster.sh
```

That script starts the test double, runs the investigation and fails if the expected causes are missing; CI runs it
on every push. The output below was captured from a real run of the built CLI (times differ per run). `kube-triage` in the
transcripts stands for `node packages/cli/dist/bin.js`:

```console
$ PROMETHEUS_URL=http://127.0.0.1:19090 \
  kube-triage investigate -n shop -s checkout --no-kubernetes --runbooks ./runbooks --since 30m

Investigation of shop/checkout
2026-12-01T13:32:16.973Z to 2026-12-01T14:02:16.973Z (30m, times in UTC)

Timeline (4 items)
  [1] 13:47:17  WARN  prometheus Memory use as a fraction of its limit: checkout-7d9c6b-x2k4q crossed > 0.9 (peak 0.97)
  [2] 13:49:17  WARN  prometheus Container restarts in the last 10m: checkout-7d9c6b-x2k4q crossed > 0 (peak 5)
  [3] 13:50:17  CRIT  prometheus Alert CheckoutRestarting is firing: checkout is restarting repeatedly
  [4] 13:50:17  WARN  prometheus CPU throttling ratio: checkout-7d9c6b-x2k4q crossed > 0.25 (peak 0.62)

Likely causes
  1. [low] Container is running out of memory
     A container was OOM-killed or is close to its memory limit.
     evidence: [1]
     - Compare memory working set with the container's memory limit over the window.
     - Check whether memory use grew after a recent deploy or traffic increase.
     runbook: Container is running out of memory (oom-killed.md)
  2. [low] Container is crash looping
     evidence: [2]
     runbook: Container is crash looping (crash-loop.md)
  3. [low] CPU is being throttled
     evidence: [4]
     runbook: CPU is being throttled (cpu-throttling.md)
```

Confidence is `low` here because only one source (Prometheus) saw the problem; it rises when independent sources
agree, for example a Kubernetes `OOMKilled` event next to the memory metric. With a deployment in the data, the
engine also reports that the problem followed a change, and says plainly that this is correlation, not proof.

### Failure modes behave like a tool you can script

```console
$ kube-triage investigate -n quiet --no-kubernetes            # nothing wrong
Timeline (0 items)
  No evidence of a problem was found in this window.
$ echo $?
0

$ PROMETHEUS_URL=http://127.0.0.1:1 kube-triage investigate -n shop --no-kubernetes   # the only source is down
Timeline (0 items)
  No evidence was found, but some sources could not be read (see below), so this does not mean nothing is wrong.
Some sources could not be read, so this picture is incomplete:
  prometheus: fetch failed
error: every data source failed, so nothing was investigated. The errors are listed in the report above.
$ echo $?
2

$ kube-triage investigate -n 'Bad_NS;drop' --no-kubernetes    # input is validated before any connector runs
error: [{ "code": "invalid_format", "path": ["namespace"], "message": "must be a DNS-1123 label" }]
$ echo $?
1
```

### Machine-readable output

```console
$ kube-triage investigate -n shop -s checkout --no-kubernetes --json | jq '.entries[0] | {id, source, severity, tags}'
{
  "id": "prometheus:memory-near-limit:checkout-7d9c6b-x2k4q",
  "source": "prometheus",
  "severity": "warning",
  "tags": ["memory-pressure"]
}
```

## Architecture

GitHub renders the diagrams below (zoom and pan with the controls on each diagram). For a diagram you can
click through, with what each part may touch and what verifies it, open
[`docs/architecture.html`](docs/architecture.html) in a browser (clone the repo, or download the file).

```mermaid
flowchart LR
  subgraph SRC["sources: read-only (GET / list / log)"]
    K8S[("Kubernetes API<br/>pods, events, logs")]
    PROM[("Prometheus<br/>range checks, alerts")]
    LOKI[("Loki<br/>LogQL range")]
    GH[("GitHub API<br/>deployments")]
  end
  subgraph CONN["@kube-triage/connectors"]
    C["plugins<br/>GET-only clients<br/>redact at the boundary"]
  end
  subgraph CORE["@kube-triage/core"]
    TL["timeline<br/>order, dedupe, redact again"]
    COR["change correlation<br/>must precede first problem"]
    RULES["hypothesis rules<br/>deterministic, cite evidence ids"]
    RB["runbook matching"]
    TL --> COR --> RULES --> RB
  end
  CLI["cli<br/>exit 0 / 1 / 2"]
  MCP["mcp-server<br/>stdio, per-tool permissions"]
  API["api<br/>auth, rate limits, audit"]
  PG[("PostgreSQL 16<br/>incidents + hash-chained audit log")]
  WEB["web<br/>read-only dashboard"]

  K8S & PROM & LOKI & GH --> C --> TL
  RB --> CLI & MCP & API
  API --> PG
  WEB -->|"GET /v1/incidents (viewer key)"| API

  classDef ext fill:#262a31,stroke:#868e9a,color:#d5d9e0;
  classDef pkg fill:#27342b,stroke:#9bc4a8,color:#e3f0e7;
  class K8S,PROM,LOKI,GH,PG ext;
  class C,TL,COR,RULES,RB,CLI,MCP,API,WEB pkg;
```

One investigation through the API, from request to stored incident:

```mermaid
sequenceDiagram
  autonumber
  participant U as client (investigator key)
  participant A as api
  participant C as connectors
  participant S as k8s / Prometheus / Loki / GitHub
  participant K as core
  participant D as PostgreSQL
  U->>A: POST /v1/investigations {namespace, service, since}
  A->>A: authenticate, role check, rate limit, concurrency gate
  A->>A: validate scope (DNS-1123 label)
  A->>C: collect evidence
  C->>S: read-only GET / list / log
  S-->>C: raw data
  C-->>A: Evidence[] (secrets already redacted)
  A->>K: buildTimeline, rules, correlation, runbooks
  K-->>A: timeline + likely causes citing evidence ids
  A->>D: insert incident, append audit entry (hash covers previous row)
  A-->>U: incident with timeline and causes
```

### Repository layout

```text
kube-triage/
├── packages/
│   ├── core/          evidence, timeline, hypothesis rules, correlation, redaction, plugins, runbooks
│   ├── connectors/    kubernetes · prometheus · loki · github-deploys (+ scenario suite, 27 cases)
│   ├── cli/           `kube-triage investigate`
│   ├── mcp-server/    MCP over stdio, one read-only tool by default
│   ├── otel/          optional OpenTelemetry export of tracing spans (off by default)
│   ├── api/           Fastify 5 + Drizzle + PostgreSQL, hash-chained audit log, API-key auth
│   └── web/           Next.js 16 dashboard (+ Playwright e2e)
├── runbooks/          11 Markdown runbooks, one or more per likely cause
├── demo/              kind cluster + broken apps, fake-prometheus.mjs, no-cluster.sh
├── live/              real Loki and real GitHub API checks
├── deploy/            Dockerfiles + Helm chart (read-only RBAC, no Secrets created)
├── docs/              BACKLOG.md, COMMIT_IDENTITY.md
└── .github/workflows/ ci · demo · live · e2e · chart · images
```

### Workflows

| Workflow | What it proves | Runs against |
| --- | --- | --- |
| `ci.yml` | install, build, typecheck, tests, web build, CLI and MCP smoke, no-cluster quickstart | PostgreSQL 16 service |
| `demo.yml` | the CLI finds three broken apps and a failing log line on a live cluster | kind, Prometheus, kube-state-metrics |
| `live.yml` | Loki and GitHub connectors against the real services, CLI spans to a collector, default Prometheus checks in `promtool` | Loki 3.4.2 and Prometheus 3.5.0 (digest-pinned), GitHub API |
| `e2e.yml` | dashboard in a real browser | PostgreSQL 16, built API and dashboard |
| `chart.yml` | `helm lint` and `helm template` | the Helm chart |
| `netpol.yml` | the chart's API NetworkPolicy blocks an unlisted port and destination and allows DNS, the Kubernetes API and a connector port (passed on one run) | kind with Calico v3.29.3 |
| `images.yml` | both container images build and run | Docker |

## Status

| Part | What it is | State |
| --- | --- | --- |
| `@kube-triage/core` | Evidence, timeline, hypothesis rules, change correlation, runbooks, redaction, plugin registry | working |
| `@kube-triage/connectors` | Kubernetes (pods, events, owning workload via ReplicaSet, Pending PVCs, HPAs at max, node pressure), Prometheus (range checks, alerts), Loki (error log patterns), GitHub deployments | working |
| `@kube-triage/cli` | `kube-triage investigate` | working |
| `@kube-triage/mcp-server` | MCP server over stdio with one read-only `investigate` tool (results include affected workloads) | working |
| `@kube-triage/otel` | Optional OpenTelemetry (OTLP/HTTP) export of the tracing spans, off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set; used by the CLI, MCP server and API | working in tests with an in-memory exporter; spans from the CLI received by a real collector in CI (one run, collector 0.119.0) |
| `@kube-triage/api` | Incident store on PostgreSQL, hash-chained audit log, API-key auth, affected workloads on incident detail, optional AI summary | working (AI summary tested against a fake provider only) |
| `@kube-triage/web` | Read-only dashboard: incident list, causes, affected workloads and timeline, and the AI summary when the API stored one | working |
| `runbooks/` | Eleven Markdown runbooks, one or more per likely cause | working |
| `deploy/` | Dockerfiles and a Helm chart with read-only RBAC | written, see below |
| `demo/` | kind cluster, Prometheus, kube-state-metrics, three broken apps, a log app and a Pending claim, plus a CI job that investigates them | working in CI (see below) |

### What has and has not been verified

- **Unit and contract tests** (fixtures, fake HTTP servers) cover core, every connector, the CLI
  and the MCP server. Every connector must pass one shared contract.
- **A scenario suite** runs 27 realistic failures (OOM, bad image, unschedulable, failing probe, bad
  deploy, a deploy after or long before the failures, sources that are down, and more) through the real
  connectors and the real engine, and checks the top likely cause, what must and must not appear, and
  that every cause cites evidence that exists. It was checked to fail when rules are broken.
- **The API is tested against a real PostgreSQL 16**, in CI through a service container: migrations,
  the audit log's append-only triggers, concurrent writers, tamper detection, authentication and roles,
  rate limits, the concurrency cap, retention and audit anchoring.
- **The dashboard** was built and viewed in a real browser (light, dark and phone width) against the
  API running on real PostgreSQL, and its standalone build was run as a non-root user on a
  read-only filesystem. A Playwright test (`packages/web/e2e`, nine tests: list, detail, affected workloads,
  AI summary label, checks that did not run, unreachable API, 404s, phone-width overflow) runs in the `dashboard-e2e` CI job against PostgreSQL 16, the built API and the
  built dashboard, and has passed twice (CI #26 and #27).
- **The Helm chart** is covered by static tests (read-only RBAC, every referenced value exists, balanced
  template blocks, secure defaults). `helm lint`, `helm template` and the image builds run in CI; they
  have not been run on a developer machine.
- **The default PromQL checks** for memory near its limit and CPU throttling are evaluated by the real
  PromQL engine (`promtool`) on synthetic multi-container series: each container is compared with its own
  limit or CFS periods, and the pod reports its worst one. The test runs when `PROMTOOL` is set, as the
  `promql` job in `live.yml` does (run locally with promtool 2.45.3). Synthetic series, not scraped from
  a cluster.
- **Verified against a live kind cluster and Prometheus, in CI:** the `demo` job creates a kind
  cluster with Prometheus, kube-state-metrics and three deliberately broken apps, runs the built CLI,
  and asserts that the OOM, bad-image and failing-probe causes are found, each citing evidence about
  its own app, with evidence from both the Kubernetes and Prometheus connectors. It passed on CI run
  #19 (commit bf83996) after one bug a live API server exposed was fixed (unset fields sent as
  `null`). That is one passing run on a small cluster; it has not been repeated enough to say how
  stable it is. The demo has since gained a fourth app (`crashlog`) and a live pod log assertion
  (backlog 2c). Two runs failed first (CI #22, #23): the API server answered the `previous=true` log
  read with a 200 whose body was only `unable to retrieve container logs for ...`, which the connector
  treated as log text. After the connector was changed to fall back to the current instance's log, the
  `demo` job passed on CI run #24 (commit d278464) with the pod log assertion included, so pod log
  reading, redaction of the fake credential and the fallback have each passed on a real cluster. The
  whole CI workflow, `demo` job included, then passed on five consecutive runs (#24 to #28, one kind
  version, one runner type), so it is stable at that sample size, not proven flake-free.
  Owner resolution (pod, ReplicaSet, Deployment) is asserted live too: the `demo` job passed on the
  commit that added the check (`crashlog` evidence grouped under `Deployment/crashlog`), one run only.
  A run just before it failed with a missing OOM cause: the live pod had `OOMKilled` as its current
  terminated state and an older error exit in `lastState`, and the connector read only `lastState`. It
  now reports both; that fix is covered by a unit test, and the `demo` job has since passed twice with it
  (runs #9 and #10), which is encouraging for an intermittent failure but a small sample.
  Pending-claim evidence is asserted live as well: the demo's `orders-data` claim (storage class that
  does not exist) must yield the `pvc-pending` cause citing `k8s.pvc.pending` evidence about that claim,
  and the `Kind demo` workflow passed with it on 98906e8 (run #13), one run only. HPA-at-max and node
  pressure evidence are still fixture-tested only.
- **Verified against a real Loki and the real GitHub API, in CI:** the `live-services` job (`live/`)
  pushes lines to a digest-pinned Loki 3.4.2, reads them back through the Loki connector and asserts
  per-pod grouping, secret redaction and service scoping; it also lists deployments of a public
  repository through the real GitHub API (list calls only) and validates them. It passed on CI run #30
  (commit 3faf24d): the Loki check passed and the GitHub check passed against `vercel/next.js`
  (5 deployments read). Limits: one run, one Loki version, one repository, and the GitHub check depends
  on a public repository still having deployments (the script falls back through a short list).
- **Not verified against anything live:** namespaced RBAC on a real cluster.

## CLI reference

```text
kube-triage investigate -n <namespace> [-s <service>] [options]

  -n, --namespace <ns>       Kubernetes namespace to investigate (validated as a DNS-1123 label)
  -s, --service <name>       limit to one service (pods named <name> or <name>-*)
      --since <dur>          how far back to look: 30m (default) | 2h | 1d
      --prometheus-url <u>   Prometheus base URL (or PROMETHEUS_URL)
      --loki-url <u>         Loki base URL (or LOKI_URL)
      --kubeconfig <path>    kubeconfig (or KUBECONFIG); --context <name> picks a context
      --no-kubernetes        skip the Kubernetes connector
      --runbooks <dir>       attach matching runbooks to each cause
      --plugin <module>      load a connector plugin module (repeatable; runs with this process's privileges)
      --json                 machine-readable timeline
      --no-color
```

With `--service`, Prometheus, Loki and Kubernetes take pods named `<name>` or `<name>-*`, so `api` does
not take in `apiserver`; Kubernetes also takes pods whose `app` or `app.kubernetes.io/name` label is the
name. A firing alert is left out only when it names a pod or workload that is not the service's.
An alert with severity `info` or `none` is shown as information and never counts as a problem.

| Exit | Meaning |
| --- | --- |
| `0` | the investigation ran (an empty report with no errors means nothing was found) |
| `1` | it could not start: no data source configured, or an option is invalid |
| `2` | it ran but **every** source failed, so nothing was actually investigated; the report lists why |

A repeated Kubernetes warning is listed at the time it first occurred (at the window's start if that was earlier),
with its count and latest time. Kubernetes folds repeats into one event, so gaps between them are not visible: an
occasional warning that started long ago counts as a problem from the start of the window.

A report with no evidence and a failed source or check never says an unqualified "no evidence of a problem",
because it could not look everywhere.
Kubernetes is only used when there is somewhere to connect: `--kubeconfig`, `$KUBECONFIG`, `~/.kube/config`, or
running inside a cluster.

```bash
pnpm install && pnpm build
node packages/cli/dist/bin.js investigate -n <namespace> [-s <service>] [--prometheus-url <url>] [--loki-url <url>]
```

## Configuration

Connectors are plugins, configured from the environment. A connector with no configuration is skipped.
Credentials are only ever read from the environment, never from arguments or tool input.

| Connector | Environment |
| --- | --- |
| `kubernetes` | `KUBECONFIG` or `KUBE_TRIAGE_KUBECONFIG`, `KUBE_TRIAGE_CONTEXT`, `KUBE_TRIAGE_NO_KUBERNETES=1` to turn it off, `KUBE_TRIAGE_POD_LOGS=1` to also read pod logs (see below) |
| `prometheus` | `PROMETHEUS_URL`, `PROMETHEUS_BEARER_TOKEN` |
| `loki` | `LOKI_URL`, `LOKI_BEARER_TOKEN`, `LOKI_TENANT_ID` |
| `github-deploys` | `GITHUB_DEPLOYS_REPO` (`owner/name`), `GITHUB_TOKEN`, `GITHUB_DEPLOYS_ENVIRONMENT`, `GITHUB_API_URL` |

Each Kubernetes API request has a 30 second deadline. If pods or events miss it, the report lists the Kubernetes source
as failed. If an optional list fails (ReplicaSets, claims, autoscalers, nodes), the other evidence is kept and the CLI,
the MCP result (`gaps`), the API and the dashboard say what was not checked, with a short redacted reason. A `403` on
listing nodes is shown as a limitation, not a failure, because it is expected when RBAC is limited to namespaces.
Tested with fake readers and the real client library against a local stand-in server, not on a live cluster with
restricted RBAC.

`KUBE_TRIAGE_DISABLE=loki,github-deploys` skips connectors by name. `KUBE_TRIAGE_RUNBOOKS=<dir>` sets the runbook directory.

**Tracing** is off by default. Set `OTEL_EXPORTER_OTLP_ENDPOINT` (or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`) and the CLI,
the MCP server and the API export one `kube-triage.investigate` span plus one `kube-triage.connector.collect` span per connector over
OTLP/HTTP (standard `OTEL_*` variables apply; `OTEL_SDK_DISABLED=true` turns it off). Spans carry the scope, connector
names and counts only; every string attribute and error message is redacted and capped before export. Tests use an
in-memory exporter, including a posted API investigation. A CI job (`otel-collector`) sends the built CLI's spans to a real OpenTelemetry Collector (contrib 0.119.0) and reads them back; it passed once (one run, CLI only, not the MCP server or API).

**Pod logs** are opt-in (`KUBE_TRIAGE_POD_LOGS=1`) because they need the extra `pods/log` permission and logs can be
sensitive. It reads the recent logs of crashing or restarted pods only (the previous instance first, falling back to
the current one when the previous instance's logs are gone or the kubelet answers "unable to retrieve container logs"; at most five
pods, a tail limit and a 64 KB cap), keeps only error lines, groups repeats, redacts secrets, and reports a pod whose
logs it cannot read as an info item instead of failing. Loki and pod logs read the same lines, so confidence counts
them as one origin, not two witnesses.

## MCP server

```bash
pnpm build
PROMETHEUS_URL=http://prometheus:9090 node packages/mcp-server/dist/bin.js
```

Speaks MCP over stdio. Every tool only reads, and every tool is annotated read-only. Configuration comes only from
the environment above, never from tool arguments, and invalid input returns a redacted tool error before any
connector runs.

| Tool | What it does | Enabled |
| --- | --- | --- |
| `investigate` | Evidence from every configured source, as a timeline with likely causes (`since` default 30m, max 7d) | by default |
| `evidence_<source>` | The same, from one source only: `evidence_kubernetes`, `evidence_prometheus`, `evidence_loki`, `evidence_github_deploys` | opt-in |
| `list_runbooks`, `get_runbook` | List runbooks, or read one as Markdown (needs `KUBE_TRIAGE_RUNBOOKS`) | opt-in |

**Per-tool permissions.** Only `investigate` is enabled unless you say otherwise. `KUBE_TRIAGE_MCP_TOOLS` is a
comma-separated list of tools to enable, or `all`; `KUBE_TRIAGE_MCP_DISABLE` removes tools from that set. A tool that
is not enabled is not registered, so it is neither listed nor callable. A misspelt name is an error at start-up, not
something silently ignored. With `KUBE_TRIAGE_RUNBOOKS` set, results also list the matching runbooks.

## API and dashboard

The API stores every investigation as an incident and records who did what in an audit log. The CLI and the MCP
server print their results and do not store them; only `POST /v1/investigations` creates incidents.

**Try it end to end** (needs Docker for PostgreSQL, and a Prometheus URL, or Loki, or a kubeconfig, for evidence):

```bash
docker compose up -d db                       # local PostgreSQL on :5432
pnpm install && pnpm build

# Two keys: the dashboard only reads (viewer); you need an investigator key to create incidents.
node packages/api/dist/keygen.js dashboard viewer
node packages/api/dist/keygen.js oncall investigator
# Each prints its key ONCE, plus a JSON entry. Put both entries in one array:
export KUBE_TRIAGE_API_KEYS='[<viewer entry>,<investigator entry>]'

export DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres
export PROMETHEUS_URL=http://localhost:9090          # or LOKI_URL, or have a kubeconfig
node packages/api/dist/server.js                     # migrates on start, listens on 127.0.0.1:8080

# In another terminal: create an incident with the investigator key...
curl -s -X POST localhost:8080/v1/investigations \
  -H "Authorization: Bearer <investigator key>" -H 'Content-Type: application/json' \
  -d '{"namespace":"shop","service":"checkout","since":"30m"}'

# ...then start the dashboard with the viewer key and open http://localhost:3000
cd packages/web
KUBE_TRIAGE_API_URL=http://127.0.0.1:8080 KUBE_TRIAGE_API_KEY=<viewer key> npx next dev
```

The server stops with a clear message if there is no database or no keys. With no connector configured, creating an
investigation returns `503 no_connectors`.

| Endpoint | Role | |
| --- | --- | --- |
| `GET /healthz` | none | liveness |
| `GET /v1/incidents`, `GET /v1/incidents/:id` | viewer | list and read |
| `POST /v1/investigations` | investigator | run connectors and store the result |
| `PATCH /v1/incidents/:id` | investigator | mark open or resolved |
| `GET /v1/audit`, `GET /v1/audit/head`, `GET /v1/audit/verify` | admin | read the audit log, get its newest entry, verify its chain |

Roles are `viewer`, `investigator` and `admin`; each includes the one before it. Only SHA-256 hashes
of keys are stored, compared in constant time. The server refuses to start without keys.

| Setting | Default | |
| --- | --- | --- |
| `KUBE_TRIAGE_RATE_LIMIT` | 120 | requests per minute for each key |
| `KUBE_TRIAGE_ANON_RATE_LIMIT` | 30 | requests per minute for each address that has not authenticated |
| `KUBE_TRIAGE_MAX_CONCURRENT` | 4 | investigations at once; extra ones get `429 busy` |
| `KUBE_TRIAGE_RETENTION_DAYS` | off | purge incidents older than this, daily; never touches the audit log |
| `KUBE_TRIAGE_TRUST_PROXY` | off | trust `X-Forwarded-For`; only behind a proxy you control |
| `KUBE_TRIAGE_RUNBOOKS` | none | directory of runbooks to point at |

Limits are per replica (in memory). Because denied requests are audited, the anonymous limit also stops
someone filling the audit log with bad keys: only the first rejection in each window is written.

**Audit log.** Append-only: the database refuses `UPDATE`, `DELETE` and `TRUNCATE`. Each row's hash
covers the previous row's, so editing or removing rows in the middle is detectable with
`GET /v1/audit/verify`. Deleting the newest rows cannot be detected from the table alone, so
`GET /v1/audit/head` returns the newest entry: record it somewhere the database cannot reach (for example your
log pipeline) and pass it back as `/v1/audit/verify?anchorSeq=…&anchorHash=…` to prove nothing was cut off the end.
Investigations, status changes, audit reads and every denied request are recorded.

**Dashboard.** `packages/web` is a Next.js app that reads the API with a `viewer` key held on the
server (`KUBE_TRIAGE_API_URL`, `KUBE_TRIAGE_API_KEY`). It has no login of its own and no actions.
Put it behind an ingress or proxy that authenticates your users.

## Deploying

`deploy/docker` has the two Dockerfiles (build from the repository root). `deploy/helm/kube-triage`
installs the API and the dashboard:

```bash
helm install kube-triage deploy/helm/kube-triage \
  --set api.database.existingSecret=kube-triage-db \
  --set api.apiKeys.existingSecret=kube-triage-keys \
  --set web.apiKey.existingSecret=kube-triage-web-key \
  --set api.connectors.prometheusUrl=http://prometheus.monitoring:9090
```

The chart never creates Secrets and refuses to render until you name them. The API's service
account can only `get`, `list` and `watch` pods, events, deployments, replica sets, persistent volume claims and horizontal pod autoscalers, never Secrets.
It also reads nodes (`get`, `list`, `watch`, nothing else) to report memory, disk and PID pressure on
nodes that host the affected pods. Nodes are cluster-scoped, so when `rbac.namespaces` is set the chart
still adds a small ClusterRole limited to nodes; set `rbac.nodes=false` to grant no cluster-scoped
permission (node pressure evidence is then simply absent).
Two optional extras are off by default: `networkPolicy.enabled=true` adds an egress-only NetworkPolicy for
the API (DNS, the Kubernetes API, the database and the connector ports) and the dashboard (DNS and the API),
and `podDisruptionBudget.enabled=true` adds a budget per workload. Both are covered by static tests, and
the `Helm chart` workflow renders them with Helm in CI (default render has neither, enabled renders two policies
and two budgets, `web.enabled=false` renders one policy; passed on one run). Rendering is not enforcement, so the
`NetworkPolicy enforcement` workflow (`deploy/netpol/check.sh`) also applies the API policy under kind v0.33.0 with Calico v3.29.3: DNS, the Kubernetes API service and a connector port worked, and an unlisted port and destination were blocked. Calico only, egress only, one run; other CNIs are untested.
Set `rbac.namespaces` to grant that in specific namespaces instead of cluster-wide. `rbac.podLogs=true` adds a single
`pods/log` `get` rule and turns on pod log reading; it is off by default. Containers run as
non-root with a read-only root filesystem and no capabilities. No Ingress is created.

## Runbooks

`runbooks/*.md` are Markdown with a small front matter block:

```
---
title: Container is running out of memory
hypotheses: oom-killed
---
```

They are guidance for people, never executed. They use read-only `kubectl` commands and leave any
change to the reader. A test requires every likely cause the engine can produce to have a runbook.
Point the CLI at a directory with `--runbooks` and each likely cause lists the runbooks that match.

## Writing a connector plugin

Implement `ConnectorPlugin` from `@kube-triage/core`: a name, a description, the environment
variables it reads, and `fromEnv(env)` returning a read-only `Connector` or `undefined` when it is
not configured. Load it with `--plugin ./my-plugin.mjs`; see
`packages/core/test/fixtures/example-plugin.mjs`. **A plugin runs with this process's privileges**, so
only load code you trust. Run any new connector through the shared contract in
`packages/connectors/test/contract.ts`.

**AI summary** is off by default and sends nothing anywhere unless you set all three of `KUBE_TRIAGE_LLM_URL` (an
OpenAI-compatible chat-completions endpoint; `https` only, except `http` on localhost), `KUBE_TRIAGE_LLM_API_KEY` and
`KUBE_TRIAGE_LLM_MODEL` (setting only some is an error). **Enabling it sends a redacted, capped digest of the evidence
(ids, severities, short summaries, subjects, and the hypotheses the rules derived; at most 50 entries, no raw data and no
tags) to that provider.** The CLI and the MCP `investigate` result then add a block labelled "AI summary (unverified)"
(`aiSummary` in JSON). The API, when the same three
variables are set on it, summarises each new investigation, stores the statements with the incident marked
`unverified`, and the dashboard shows them under "AI summary (unverified)". Incidents created while it was off get none,
and retention deletes the summary with its incident. If the provider fails, the incident is still stored and the
`POST` response carries `aiSummaryError`; the audit entry records `aiSummary` as `ok`, `empty` or `error`. With the
Helm chart, set the URL and model in `api.env` and the key through `api.secretEnv`, and if the NetworkPolicy is on,
make sure the `connectors` group reaches the provider. Statements that do not cite evidence ids from the digest are dropped, and a timeout (30 s), an
HTTP error, an oversized reply or an unusable reply leaves the timeline exactly as it was. The key is only sent as a
bearer header, redirects are refused, and error messages carry the HTTP status only. Tested against a local fake HTTP
server; it has not been run against a real model provider, and a model can still be wrong about cited evidence.

## Safety model

- **Read-only by construction.** The Kubernetes connector depends on a `KubeReader` interface with
  only list and log-read methods. The Prometheus, Loki and GitHub clients send only `GET`, to allowlisted
  endpoints, and refuse anything else. The Helm chart grants only `get`, `list` and `watch` (and `get` on
  `pods/log` if you switch that on). MCP tools are all read-only and opt-in beyond `investigate`.
- **Secrets are redacted** at the connector boundary and again when the timeline is built: bearer
  tokens, JWTs, cloud keys, common provider API keys, private keys, cookie headers, URL credentials, and values of
  keys such as `password` or `token`, including quoted values that hold escaped quotes or are cut off before the
  closing quote. This is pattern matching: a secret with no recognisable shape or label gets through.
- **Input is validated.** Namespace and service must be valid Kubernetes names, which also keeps them
  safe to embed in PromQL and LogQL; label values are escaped.
- **Explainable.** Likely causes come from deterministic rules, and each lists the evidence it rests on.
  Confidence rises when independent sources agree. A change is only suspected if it precedes the first
  problem. A container that keeps restarting may have been failing since its pod started, so unless a back-off
  event shows otherwise, only a change made before then is suspected. A container that is running and last
  terminated before the window is shown as history and supports no cause. The output says plainly that this is
  correlation, not proof.
- **Accountable.** Access to stored incidents is authenticated, role-checked, rate-limited and audited, and the audit
  log can be anchored outside the database.
- **Partial results beat none.** If one source fails, you still get a timeline plus a note saying
  what could not be read.

## Development

```bash
docker compose up -d db
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres
pnpm build       # tsc -b
pnpm typecheck   # builds the libraries, then checks sources, tests and the dashboard (works on a fresh clone)
pnpm test        # vitest, runs against source; API tests need DATABASE_URL and skip without it
pnpm build:web   # next build
pnpm --filter @kube-triage/web exec playwright install chromium
pnpm --filter @kube-triage/web test:e2e   # dashboard browser test; needs DATABASE_URL and both builds
```

Commits must carry an email that is verified on the GitHub account to count as contributions; see
[docs/COMMIT_IDENTITY.md](docs/COMMIT_IDENTITY.md) for how to check.

## Roadmap

See [docs/BACKLOG.md](docs/BACKLOG.md). Releases are set up with changesets and a manual provenance publish workflow ([docs/RELEASING.md](docs/RELEASING.md)); nothing has been published yet and the publish job has never run. The tracing seam for self-observability is in core and the CLI, MCP server and API can export it over OpenTelemetry when an endpoint is set (off by default; CLI spans were received by a real collector on one CI run, the others are tested with an in-memory exporter). The NetworkPolicy has been enforce-checked under Calico on one CI run. The core now has the provider-independent part of an optional LLM summary layer (a `Summarizer` seam, a redacted and capped evidence digest as its only input, and strict citation checks on what comes back); an opt-in OpenAI-compatible adapter is wired into the CLI, the MCP server, the API and the dashboard (tested against a fake HTTP server only, never a real provider). Repeated Kubernetes warnings are timed from when they started (tested with fixtures only). A termination from before the window no longer counts as a present problem (tested with fixtures only). Next: a first real-provider check and a first npm publish (both need the owner), then actions that need explicit approval and are audit-logged.

## License

MIT. See [LICENSE](LICENSE).

# Backlog

Ordered. Work takes the first unchecked item, ships it with tests, and ticks it off in the same
commit. Items are sized to finish in one focused session; split an item if it is bigger than that.
Add newly discovered items where they belong, with a done-criterion.

Ground rules for every item: connectors stay read-only, secrets stay redacted at every boundary,
scope input stays validated, and nothing is described as verified against a live cluster unless a
test in CI does that.

## Foundation

- [x] **1. MCP server: `investigate` tool.** New package `@kube-triage/mcp-server` on the official
  MCP SDK over stdio, one read-only tool `investigate(namespace, service?, since?)` returning the
  same timeline as the CLI. Move `parseDuration` into core so the CLI and server share it.
  *Done when:* tests drive it through an in-memory MCP client with fake connectors (valid result,
  invalid scope gives a redacted tool error without calling a connector, a failing connector gives a
  partial timeline), and CI smoke-runs the built binary's `tools/list`.
- [x] **2. kind demo and end-to-end CI (written).** `demo/` has a kind config, a minimal Prometheus
  with kube-state-metrics, three deliberately broken apps (OOM, bad image, failing liveness probe),
  `demo/run.sh` that brings it up and runs the built CLI, `demo/assert-timeline.mjs` that checks the
  expected causes, static tests for all of it, and a `demo` job in CI. The job has never run: this
  was written without Docker or kind available, so none of the live behaviour is verified yet.
- [x] **2b. Make the `demo` CI job green.** The first live run found one bug (the API server sends
  unset fields as `null`, for example `eventTime`, which the Kubernetes schema rejected, so all
  Kubernetes evidence was lost); it is fixed with a test. The next run (CI #19, bf83996) passed:
  "Demo assertions passed (3 expected causes found)". README states the CLI was verified against a
  live kind cluster and Prometheus (not Loki, GitHub or pod logs).
- [x] **2c. Live pod log coverage in the demo (written).** The demo has a fourth app (`crashlog`) that
  logs an error containing a fake credential and exits, `demo/run.sh` runs the CLI with
  `KUBE_TRIAGE_POD_LOGS=1`, and the assertions require pod log evidence about that app and that the
  fake secret never reaches the timeline. Static tests cover the assertions and manifests. The new
  parts have not run on a cluster yet: this run had no Docker or kind.
- [x] **2d. Confirm the live pod log assertion and measure demo stability.** The log-based cause is
  asserted in passing CI runs, and the CI workflow (including the `demo` job) passed on five
  consecutive runs on the fixed code: #24 (d278464), #25, #26, #27 and #28 (44eeea6). README's
  "Not verified" list no longer has pod logs. *Cause history:* CI #22 (441d9c9) had no log evidence
  for `crashlog`; CI #23 (7629dfd) showed the `previous=true` read returning a 200 with only
  `unable to retrieve container logs for containerd://...`, handled by falling back to the current
  instance. Limits: one kind version and runner type; five runs is a small sample.
- [x] **2e. Live Loki and GitHub-deployments checks (written).** `live/loki-live.mjs` pushes lines to a
  real Loki (image pinned by digest, started in CI) and reads them back through the Loki connector,
  asserting per-pod grouping, secret redaction and service scoping. `live/github-live.mjs` lists
  deployments of public repositories through the real GitHub API (list calls only) and validates them.
  Both use pure assertions in `live/assert-live.mjs`, unit-tested, and run in the new `live-services`
  CI job. Not run on real services yet: this run had no Docker daemon and no GitHub access to other
  repositories (the Loki script was only run against a small local fake).
- [x] **2f. Get `live-services` green and record the result.** Push, read the CI run, and fix whatever
  the real services show (as with the demo: expect surprises such as Loki ingestion delay, response
  shapes, or none of the candidate repositories having deployments). *Done when:* the job passes in CI,
  and the README moves Loki and GitHub from "not verified" to verified, with the limits stated (one
  Loki version, a few runs, which repository was used). *Result:* passed first time on CI #30
  (3faf24d): Loki 3.4.2 checks passed and GitHub passed against `vercel/next.js`; one run only, so
  stability is not yet measured.
- [x] **3. Scenario test suite.** 20 scenarios through the real connectors and engine, each with the
  expected top likely cause; the suite reports a pass rate. Add a scenario whenever a diagnosis bug is found.
- [x] **4. Dashboard end-to-end test in CI.** Playwright against the built dashboard, the API and
  the CI PostgreSQL: the list and a detail page render, an unreachable API shows the error page, a
  bad id gives 404, and no horizontal overflow at phone width. *Done when:* the job passes in CI. (Passed in CI #26 and #27.)
  *Status:* written (`packages/web/e2e`, `dashboard-e2e` CI job) and the six tests pass locally
  against a real PostgreSQL 16, the built API and the built dashboard. The CI job itself has not
  run yet; tick this item when it passes, and fix whatever the runner shows (for example browser
  install) if it does not.

## Evidence quality

- [x] **5. Pod logs with redaction.** (Opt-in, behind `KUBE_TRIAGE_POD_LOGS`.) Add recent log tail (including previous container) to the
  Kubernetes reader, redacted at the boundary, size-capped, as evidence. *Done when:* tests prove
  secrets in logs never reach the timeline and that huge logs are truncated.
- [x] **5b. Redaction must not stall on large input.** A 64 KB log line with no separators took 5 to 6
  seconds to redact (quadratic regex backtracking), blocking the process. *Done when:* unit tests redact
  64 KB adversarial inputs in under a second each with the same results for existing cases.
- [x] **5c. Redact more credential shapes.** These passed through unchanged: URL passwords with an empty
  user (`redis://:pw@host`) or containing `@`, GitHub fine-grained, GitLab, Slack, Google, npm, Stripe and
  `sk-` keys, a private key cut off before its END line, cookie headers, `--password x` style flags, escaped
  JSON and `Authorization: ApiKey`. *Done when:* a unit test per shape proves the secret is gone and ordinary
  look-alike text is unchanged. Redaction is still pattern matching: an unlabelled random string is not caught.
- [x] **6. Ownership chain.** Pods resolve through their ReplicaSet to the owning Deployment (or
  StatefulSet, DaemonSet, Job) via controller owner references, and evidence carries an optional
  `workload`. `groupByWorkload` in core and an "Affected workloads" section in the CLI output group
  failing pods by workload. A bad-rollout fixture groups the failing pods and the rollout event under
  the Deployment; unresolvable owners stay ungrouped. Fixture-tested only, not yet run on a live cluster.
- [x] **6b. Show workloads in the MCP, API and dashboard (written).** `affectedWorkloads` in core
  (workloads with something above info) is shared by the CLI, the MCP `investigate` result
  (`workloads`), the API incident detail (`workloads`) and the dashboard "Affected workloads"
  section. Tests cover core, MCP (in-memory client), API (against PostgreSQL 16, run locally) and the
  web view model; the demo assertions now require `crashlog` evidence to carry
  `Deployment/crashlog`. Not yet seen on a live cluster: the new demo assertion has not run in CI.
- [x] **6c. Confirm the workload assertion in CI.** The `demo` job passed with the
  `crashlog`-under-Deployment check on 5424404 (one run), so README now says owner resolution was
  verified on kind. A run on 4d4afa0 failed with a missing OOM cause: `state.terminated` was
  `OOMKilled` while `lastState` held an older `Error` exit, and the connector only read `lastState`. Fixed
  (both terminations are reported) with a unit test.
- [x] **6d. Cover the workloads section in the dashboard e2e.** The Playwright fixture's evidence
  carries `Deployment/checkout` and a new test asserts the "Affected workloads" section shows the
  workload, its pod and the cited evidence number (seven tests now; passed locally against PostgreSQL 16).
- [x] **6e. Re-confirm the demo after the termination fix.** The `Kind demo` workflow passed on
  f081bcf (run #9, the `OOMKilled` current-state fix) and on f36994d (run #10). Two runs, one kind
  version and runner type: the earlier OOM failure was intermittent, so this is encouraging, not proof.
- [x] **7. Claim and autoscaler evidence (slice of node, HPA and PVC).** A Pending
  PersistentVolumeClaim (`pvc-pending`) and an HPA at its maximum that still wants more
  (`hpa-maxed`, from the `ScalingLimited: TooManyReplicas` condition) each have a fixture-tested
  evidence rule, a hypothesis, a runbook, a scenario and chart RBAC (read-only `persistentvolumeclaims`,
  `autoscaling/horizontalpodautoscalers`). Fixture-tested only, not seen on a live cluster.
- [x] **7b. Node conditions.** `MemoryPressure`, `DiskPressure` and `PIDPressure` True on nodes that
  host the in-scope pods become `node-pressure` evidence, with a hypothesis, runbook and two scenarios
  (blamed when the node hosts the pods, not blamed otherwise). Nodes are cluster-scoped, so the chart
  adds a nodes-only read rule (in the ClusterRole, or its own ClusterRole when `rbac.namespaces` is
  set; `rbac.nodes=false` turns it off), pinned to `get`, `list`, `watch` by a chart test. A forbidden
  node list only drops this evidence. Fixture-tested only, not seen on a live cluster.
- [x] **7c. Exercise claim evidence in the kind demo (written).** The demo has a Pending claim
  (`orders-data`, storage class that does not exist) and `demo/assert-timeline.mjs` requires the
  `pvc-pending` cause citing `k8s.pvc.pending` evidence about that claim. Static tests cover the
  assertion and the manifest. Not run on a cluster yet: this run had no kind.
- [x] **7d. Confirm the claim assertion in CI.** The `Kind demo` workflow passed on 98906e8 (run
  #13) with the `pvc-pending` check, so README says Pending-claim evidence was verified on kind (one
  run only). The same push exposed a stale `Helm chart` workflow step (it still expected no
  ClusterRole when `rbac.namespaces` is set, which item 7b deliberately changed); the step now
  expects exactly the nodes-only ClusterRole, and none with `rbac.nodes=false`. Not run locally (no
  helm in this container); confirm the `Helm chart` workflow is green on the next push.
- [x] **8. Finer-grained MCP tools.** Separate tools for pod status, events and a single Prometheus
  check, with per-tool permissions in config. *Done when:* a tool disabled in config is not listed
  and cannot be called.
- [x] **9. Runbooks in the MCP and API results.** Return matching runbook ids and titles next to
  each likely cause, and show them in the dashboard. *Done when:* tests cover all three.
- [x] **9b. Deadline on Kubernetes API requests.** The adapter set no timeout and dropped the caller's
  `AbortSignal`, leaving only the HTTP library's five minute default on each request. Every request,
  including the response body and pod log reads, now has a 30 second deadline (`timeoutMs` on
  `createKubeReader`) and honours the signal. Tested with the real client library against a local
  server that never answers or stalls mid-body; not run against a live API server here.
- [x] **9c. Say when optional Kubernetes evidence is missing.** ReplicaSets, PVCs, HPAs and nodes that
  cannot be listed (RBAC, a timeout, a server error) are dropped silently, so an empty timeline can
  read as "no evidence of a problem". *Done when:* a failed optional list is visible in the report
  (CLI, MCP, API and dashboard) without losing the other evidence, its message is redacted, and an
  expected `403` for cluster-scoped nodes under namespaced RBAC is worded as a limitation, not a
  failure. Tests cover a failing and a forbidden list. *Result:* connectors report gaps through
  `CollectOptions.reportGap`; the timeline carries them as `gaps` (`failed` or `limitation`), shown by the
  CLI, MCP, API and dashboard, and an empty report with a failed check is no longer worded or titled as
  healthy. Tested with fake readers, the real client library against a local server answering 403,
  PostgreSQL 16 and the browser tests (run locally). Not run on a live cluster.

## Release and operations

- [x] **10. Releases (written).** Changesets (`.changeset/`), publish metadata (repository, public
  access, provenance) on the five library and binary packages, and `release.yml`: a dry-run job on
  every push and pull request (`pnpm publish --dry-run` for every public package, no secrets), and a
  manual publish job restricted to `main`, behind the `npm-release` environment, with
  `id-token: write` and the npm token exposed to that one step. Static tests cover all of it;
  `docs/RELEASING.md` explains the flow. The publish job has never run.
- [x] **10b. Confirm the release dry run in CI.** The `Release` workflow's `dry-run` job passed on
  58a8d1f (run #1): build, then `publish --dry-run` packed all five public packages (the publish job
  was skipped, as designed). Reading the tarballs found that none shipped a LICENSE or README despite
  `"license": "MIT"`, so each package now has the MIT text and a short README, and the release test
  checks both are present and that every package packs only `dist/` (plus `migrations/` for the API),
  the licence, the readme and `package.json`.
- [ ] **10c. First publish (needs the owner).** *Done when:* after the owner creates the `npm-release`
  environment, the `NPM_TOKEN` secret and the `@kube-triage` npm scope, and a changeset bumps the
  packages off `0.0.0`, a manual run of the `Release` workflow from `main` publishes with provenance
  visible on npm. A scheduled run without those must not attempt it.
- [x] **11. Self-observability: tracing seam in core.** `Tracer`/`TraceSpan` interfaces and a
  no-op default in `@kube-triage/core` (no new dependency), `investigate` takes an optional `tracer`
  and records one `kube-triage.investigate` span plus one `kube-triage.connector.collect` span per
  connector (scope namespace and service, connector name, evidence and error counts). Every string
  attribute and error message is redacted and capped before it reaches the tracer, and a tracer that
  throws never affects the investigation. Unit-tested with a recording tracer, including a secret in
  a connector error. Nothing exports spans yet.
- [x] **11b. OpenTelemetry export for the CLI and MCP server, off by default.** New package
  `@kube-triage/otel`: an adapter from `Tracer` to `@opentelemetry/api` and an OTLP/HTTP exporter,
  enabled only when `OTEL_EXPORTER_OTLP_ENDPOINT` (or the traces endpoint) is set and
  `OTEL_SDK_DISABLED` is not `true`; wired into the CLI (flushed before exit) and the MCP server
  (flushed on stdin close or a signal). Tests use an in-memory span exporter: spans are produced
  when enabled, none when disabled, and a secret in an attribute, a later attribute or an error
  never reaches an exported span; the MCP server passes its tracer to `investigate`. README
  documents the setting. Not sent to a real collector yet. The OpenTelemetry packages are pinned to a
  mutually compatible set (`api` 1.9.x, SDK 2.12, exporter 0.223.2) because the newest exporter lines
  need `api` 1.10, which the 2.x SDK's peer range excludes.
- [x] **11c. OpenTelemetry export in the API.** `buildApp` takes an optional `tracer` and passes it to
  `investigate` for `POST /v1/investigations`; the server creates it with `createTelemetry` (service
  `kube-triage-api`, off unless an OTLP endpoint is set) and flushes it on shutdown. Tested against
  PostgreSQL 16 with an in-memory exporter: a posted investigation yields the investigate and connector
  spans with no secret from a connector error, and nothing is exported (and the route works) when
  tracing is off or no tracer is given.
- [x] **11d. Real collector check in CI (written).** `live/otel-live.mjs` runs the built CLI (against a
  local fake Loki, so no cluster) with `OTEL_EXPORTER_OTLP_ENDPOINT` pointing at a real
  `otel/opentelemetry-collector-contrib` container (0.119.0, pinned by digest, file exporter) and reads
  the spans back from the file; pure assertions in `live/assert-live.mjs` are unit-tested. New
  `otel-collector` job in `live.yml`. Running the script against a stand-in OTLP receiver found two real
  bugs, fixed with tests: connector spans were not children of the investigate span (separate traces),
  and no `service.name` resource attribute was ever set, so every service showed as `unknown_service`.
  Not run against a real collector yet: this run had no Docker daemon.
- [x] **11e. Confirm the collector check in CI.** The `otel-collector` job passed on 7c60927 (Live
  services run 49770044988): the built CLI's spans, for a healthy run and for one whose only source
  failed, were received by a real OpenTelemetry Collector contrib 0.119.0 and read back from its file
  exporter, with parent/child nesting, `service.name` and no secret. One run, one collector version, the
  CLI only (the MCP server and API export through the same adapter but were not sent to the collector).
- [x] **12. API hardening.** Per-key rate limit, a cap on concurrent investigations, a retention
  policy for old incidents, and an endpoint that exports the latest audit hash so it can be anchored
  outside the database. *Done when:* each has an integration test against PostgreSQL.
- [x] **13. Chart extras (written).** An optional egress NetworkPolicy (`networkPolicy.enabled`, off by
  default) for the API (DNS, Kubernetes API, database, connector ports; peers configurable per group, any
  destination on those ports when none are named) and the dashboard (DNS and the API port), and an
  optional PodDisruptionBudget per workload (`podDisruptionBudget.enabled`, off by default). Ingress is
  not restricted. Static tests cover defaults, egress-only, no catch-all rule and the budget selectors,
  and `chart.yml` has a render step for both. Helm was not available in this run, so neither template
  has been rendered or linted yet.
- [x] **13b. Confirm the chart extras in CI.** The `Helm chart` workflow passed on 7c6b40e (run
  50026360686): `helm lint`, the default render with neither object, the enabled render with two
  policies (and no ingress rule) and two budgets, `web.enabled=false` with one policy, and
  `minAvailable`. No template fixes were needed. One run, one Helm version; rendering is not enforcement.
- [x] **13c. Enforce-check the NetworkPolicy under a CNI (written).** `deploy/netpol/check.sh` and the
  `NetworkPolicy enforcement` workflow create a kind cluster without the default CNI, install Calico
  v3.29.3 (manifest pinned by sha256), apply the chart's rendered API policy to a probe pod carrying the
  API labels, and check: before the policy a second port is reachable; after it DNS, the Kubernetes API
  service and a connector port work, and an unlisted port and an unlisted destination are blocked. Static
  tests cover the script, kind config and probe labels. No Docker daemon was available in this run, so
  the script has never run locally (it passed in CI, see 13d).
- [x] **13d. Get `netpol.yml` green and record the result.** Passed first time on 4695743 (run
  50473623158) with kind v0.33.0 (node image v1.37.0) and Calico v3.29.3: both ports reachable before the
  policy; after it DNS, the Kubernetes API service (443) and port 9090 work, port 8081 on the same
  destination and 1.1.1.1:80 are blocked. One run, one CNI (Calico), egress only; stability not measured.

## Done

- [x] **Loki connector.** Read-only LogQL range queries, errors grouped per pod and message shape,
  secrets redacted. Passes the shared connector contract with a fake HTTP server.
- [x] **Deploy correlation.** Read-only GitHub deployments connector, rollouts tagged from Kubernetes
  events, and a recent-change hypothesis that only blames a change preceding the first problem.
- [x] **Connector plugin interface.** `ConnectorPlugin` and `PluginRegistry` in core, built-in
  plugins for every connector, and `--plugin` in the CLI.
- [x] **Runbooks as Markdown.** Eleven runbooks, a loader with size and count limits, and a test that
  ties every likely cause to a runbook.
- [x] **API.** Fastify, Drizzle and PostgreSQL; incident store; append-only hash-chained audit log;
  API-key auth with roles. Tested against a real PostgreSQL.
- [x] **Web dashboard.** Next.js and Tailwind; incident list, likely causes and timeline; server-side
  key; security headers.
- [x] **Helm chart and images.** Read-only RBAC (get, list, watch; never Secrets), optional
  per-namespace Roles, secrets referenced by name, hardened containers. Static tests run in the test
  suite; `helm lint`, `helm template` and the image builds run in CI.

## Later

- [x] **14. Optional LLM summary layer, off by default,** that only summarises collected evidence and
  cites evidence ids. *Core seam:* `summarizeTimeline` in core takes an optional `Summarizer` and passes it
  only a redacted, capped digest (no raw `data`, no tags, at most 50 entries, most severe first);
  statements that are malformed or cite an id outside the digest are dropped, text is redacted and capped,
  a throwing summarizer gives a redacted error, and no summarizer means nothing is built. The deterministic
  timeline and hypotheses are never changed by it.
- [x] **14b. LLM provider adapter and wiring.** `createLlmSummarizer` and `summarizerFromEnv` in core: an
  OpenAI-compatible chat-completions client, enabled only when `KUBE_TRIAGE_LLM_URL`,
  `KUBE_TRIAGE_LLM_API_KEY` and `KUBE_TRIAGE_LLM_MODEL` are all set (a partial set is an error), HTTPS only
  (plain http on localhost), no embedded URL credentials, redirects refused, 30 s timeout, 64 KB request and
  256 KB response caps, errors by HTTP status only. The CLI (text block "AI summary (unverified)", `aiSummary`
  in `--json`) and the MCP `investigate` and evidence tools (`aiSummary`) use it. Tests with a local fake
  HTTP server prove the body holds only the digest (no secret, no `data`, no tags), invalid or uncited replies
  give no summary, timeout, HTTP error, oversized reply and redirect leave the timeline unchanged, and
  nothing is requested when unset. README documents what is sent. Not run against a real provider.
- [x] **14c. AI summary in the API and dashboard, and a real-provider check.** Pass the summarizer to
  `POST /v1/investigations`, store the statements with the incident marked unverified, and show them in the
  dashboard under a clear label. *Done when:* API tests (PostgreSQL) cover stored, absent-when-off and
  provider-failure cases, a web view-model test covers the label, and the README records one manual or CI run
  against a real provider if a key is available (otherwise it keeps saying it was not run). *Result:* a
  migration adds `incidents.ai_summary`; the API stores only validated statements, records
  `aiSummary: ok|empty|error` in the audit entry and returns `aiSummaryError` on a provider failure without
  failing the investigation; the dashboard labels the section "AI summary (unverified)" (web view-model and
  browser tests). API tests ran against PostgreSQL 16. No provider key was available, so it has still not
  been run against a real provider.
- [ ] **14d. Real-provider check (needs the owner).** *Done when:* with a key the owner supplies, one manual
  or CI run through the CLI or API against a real OpenAI-compatible endpoint returns at least one cited
  statement, and the README records the provider, model and date. A scheduled run without a key must not
  attempt it.
- [x] **17. Keep every rollout step.** Kubernetes events were identified by object and reason only, so a
  Deployment's scale-up, scale-down and rollback (all `ScalingReplicaSet`) collapsed into the newest one.
  When that came after the first failure, the recent-change hypothesis was lost. Scaling events are now
  identified by their message too; a connector test runs a bad rollout and rollback through `investigate`.
- [x] **18. Time repeated warnings from when they started.** An aggregated Kubernetes warning (`count`
  above 1) is placed at its `lastTimestamp`, so a crash loop that began just after a rollout but is still
  repeating looks like it started when the investigation ran, and recent-change can be missed. *Done
  when:* a warning event whose `firstTimestamp` is inside the window is observed at that time (one that
  began before the window is not placed outside it), its summary still says how often it repeated, and a
  test shows the rollout being correlated with a long-running failure. Check whether pod container states,
  which also carry only the latest termination, need the same treatment. *Result:* warnings (legacy
  `count` and newer `series` events) are placed at their first occurrence, or at the window's start if
  they began earlier; events sharing an object and reason are combined so the earliest start survives.
  Container states do need it, but pod status holds no first termination time: split into 18b.
  Fixture-tested only, not seen on a live cluster.
- [x] **18b. Do not date a long crash loop by its latest restart.** `waiting` and `terminated` container
  evidence is observed at the latest termination, and `restarts` at the end of the window. Usually an
  earlier `BackOff` event or `Ready=False` transition gives the start, but without them a rollout that
  happened during a crash loop can be blamed for it. *Done when:* a test has a pod that started before a
  rollout, with several restarts and only pod status, and no `recent-change` cause is reported; a pod
  created by the rollout is still correlated. *Result:* a container that is failing now with two or more
  restarts carries `earliestOnset` (the pod's start time), and recent-change only blames a change made
  before that. A crash-loop `BackOff` event for the pod settles the start instead. Restarts of a
  recovered container are ignored. Fixture-tested only, not seen on a live cluster.
- [x] **19. Old terminations are history, not present problems.** Pod status keeps a container's latest
  termination indefinitely, so one OOM kill or error exit months ago raised `oom-killed` and `crash-loop` in a
  30 minute window, and, as the earliest "problem", stopped any change from ever being blamed. *Done when:* a
  running container whose latest termination is before the window supports no cause and does not hide a
  rollout; one still waiting to restart is still reported. *Result:* it appears as `info`
  (`k8s.pod.earlier-termination`), takes no pod log slot unless the pod is not ready (then the current
  instance is read), with connector tests and a scenario. Fixture-tested only, not seen on a live cluster.
- [x] **20. Redact the whole of a quoted secret.** A quoted value was read up to the next quote, so an
  escaped quote inside it (normal in JSON logs) left the rest of the secret in the clear, and a value cut off
  before its closing quote lost only its first word (`--password` with a cut-off value lost nothing). *Done
  when:* tests show neither leaks, for assignments, escaped JSON and flags, without slowing large input.
  *Result:* an escape-aware reading is applied alongside the plain one and everything either finds is redacted;
  a cut-off value is redacted to the end of its line. A one-off differential fuzz (2,000,000 random inputs)
  found nothing the old code removed that the new code keeps. Unit-tested only.
- [x] **21. Notice-level alerts are not problems.** A firing alert with severity `info` or `none` was raised
  to `warning`. Such alerts often fire for weeks, so one became the "first problem" and no change could be
  blamed. *Done when:* they are `info`, and a scenario shows an old notice not hiding a bad deployment.
  *Result:* done, with a connector test over the severity values. Fixture-tested only.
- [x] **22. Keep every firing alert.** A Deployment alert scraped by an exporter took its name from the
  exporter's `service` label, so alerts about two Deployments shared an id and one was dropped; series that
  differ only in other labels kept only the newest start, and possibly the lower severity. *Done when:*
  tests show both objects kept, and one alert's series keeping the earliest start and worst severity.
  *Result:* the subject comes from the object labels, and same-id series are combined. Fixture-tested only,
  not checked against real alerting rules or a live Alertmanager or Prometheus.
- [ ] **23. A long-firing alert about something else hides a rollout.** A `warning` or `critical` alert that
  started before the window counts as the first problem, whatever it is about, so no change inside the
  window is blamed. *Done when:* a test shows such an alert on an unrelated object not stopping a rollout
  being correlated with a pod that failed right after it, while one on the affected workload from before
  the change still does.
- [ ] **15. Actions with approval.** Any mutating action requires an explicit approval step and an
  audit-log entry first. Not to be started until a human has reviewed the MCP permissions model (item 8, done) and the API hardening (item 12, done).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { LOKI_LIVE, OTEL_LIVE, checkCollectorSpans, checkGithubEvidence, checkLokiEvidence, parseCollectorSpans } from "../assert-live.mjs";

/**
 * Static checks on the live-service verification. They run without Loki or network access. The
 * real verification is the `live-services` job in CI.
 */
const lokiEvidence = (over: Record<string, unknown> = {}) => [
  { id: "loki:1", source: "loki", subject: { name: LOKI_LIVE.pod }, data: { count: LOKI_LIVE.errorCount }, summary: "Log errors in api: ERROR upstream timeout", ...over },
  { id: "loki:2", source: "loki", subject: { name: LOKI_LIVE.pod }, data: { count: 1 }, summary: "Log errors in api: ERROR login failed token=[REDACTED]" },
  { id: "loki:3", source: "loki", subject: { name: LOKI_LIVE.otherPod }, data: { count: 1 }, summary: "Log errors in worker: FATAL" },
];
const deploy = (id: string, over: Record<string, unknown> = {}) => ({
  id, source: "github-deploys", kind: "github.deployment", observedAt: "2026-01-01T00:00:00.000Z",
  data: { sha: "a".repeat(40), state: "success" }, ...over,
});

describe("checkLokiEvidence", () => {
  it("passes for grouped, redacted evidence", () => expect(checkLokiEvidence(lokiEvidence())).toEqual([]));
  it("fails when repeats were not grouped", () => {
    expect(checkLokiEvidence(lokiEvidence({ data: { count: 1 } })).join()).toContain("grouped");
  });
  it("fails when the secret leaks or is not redacted", () => {
    expect(checkLokiEvidence(lokiEvidence({ summary: `x ${LOKI_LIVE.secret}` })).join()).toContain("secret");
    const unredacted = lokiEvidence().map((e) => ({ ...e, summary: "ERROR plain" }));
    expect(checkLokiEvidence(unredacted).join()).toContain("not reported with the secret redacted");
  });
  it("fails when nothing came back", () => expect(checkLokiEvidence([]).join()).toContain("no evidence about pod"));
  it("checks service scoping both ways", () => {
    expect(checkLokiEvidence(lokiEvidence(), { service: "api" }).join()).toContain(LOKI_LIVE.otherPod);
    expect(checkLokiEvidence(lokiEvidence().slice(0, 2), { service: "api" })).toEqual([]);
    expect(checkLokiEvidence([], { service: "nonexistent" })).toEqual([]);
    expect(checkLokiEvidence(lokiEvidence(), { service: "nonexistent" }).join()).toContain("unknown service");
  });
  it("flags non-error lines and wrong sources", () => {
    expect(checkLokiEvidence(lokiEvidence({ summary: "healthy request served" })).join()).toContain("non-error");
    expect(checkLokiEvidence(lokiEvidence({ source: "kubernetes" })).join()).toContain("expected loki");
  });
});

describe("checkGithubEvidence", () => {
  it("passes for valid deployments", () => expect(checkGithubEvidence([deploy("a"), deploy("b")])).toEqual([]));
  it("fails on empty, duplicate, malformed or token-leaking evidence", () => {
    expect(checkGithubEvidence([]).join()).toContain("no deployment evidence");
    expect(checkGithubEvidence([deploy("a"), deploy("a")]).join()).toContain("duplicate");
    expect(checkGithubEvidence([deploy("a", { data: { sha: "abc", state: "x" } })]).join()).toContain("commit sha");
    expect(checkGithubEvidence([deploy("a", { observedAt: "nope" })]).join()).toContain("valid time");
    expect(checkGithubEvidence([deploy("a", { summary: "ghp_secret" })], { token: "ghp_secret" }).join()).toContain("token");
  });
});

const attr = (key: string, value: string) => ({ key, value: { stringValue: value } });
const span = (name: string, traceId: string, attrs: any[], extra: Record<string, unknown> = {}) => ({ name, traceId, spanId: name + traceId, parentSpanId: "", attributes: attrs, status: {}, ...extra });
/** One collector file line, shaped like the OTLP/JSON the file exporter writes. */
const exportLine = (spans: unknown[], service = OTEL_LIVE.serviceName) =>
  JSON.stringify({ resourceSpans: [{ resource: { attributes: [attr("service.name", service)] }, scopeSpans: [{ spans }] }] });
const trace = (id: string, { error = false, parent = "p1" } = {}) =>
  exportLine([
    span("kube-triage.investigate", id, [attr("kube_triage.namespace", OTEL_LIVE.namespace)]),
    span("kube-triage.connector.collect", id, [attr("kube_triage.connector", OTEL_LIVE.connector)], { parentSpanId: parent, status: error ? { code: 2, message: "boom" } : {} }),
  ]);

describe("checkCollectorSpans", () => {
  it("parses spans, their service and attributes", () => {
    const spans = parseCollectorSpans(trace("t1") + "\nnot json\n");
    expect(spans.map((s) => s.name)).toEqual(["kube-triage.investigate", "kube-triage.connector.collect"]);
    expect(spans[0]).toMatchObject({ service: OTEL_LIVE.serviceName, attributes: { "kube_triage.namespace": OTEL_LIVE.namespace } });
  });
  it("passes for a healthy trace and for an error trace when it is expected", () => {
    expect(checkCollectorSpans(trace("t1"))).toEqual([]);
    expect(checkCollectorSpans(trace("t1") + "\n" + trace("t2", { error: true }), { expectConnectorError: true })).toEqual([]);
    expect(checkCollectorSpans(trace("t1", { error: true }).replace('"code":2', '"code":"STATUS_CODE_ERROR"'), { expectConnectorError: true })).toEqual([]);
  });
  it("fails when nothing, or the wrong thing, arrived", () => {
    expect(checkCollectorSpans("").join()).toContain("no kube-triage.investigate span");
    expect(checkCollectorSpans(exportLine([span("kube-triage.investigate", "t1", [])])).join()).toContain("no connector span for loki");
    expect(checkCollectorSpans(trace("t1"), { expectConnectorError: true }).join()).toContain("error=true");
    expect(checkCollectorSpans(trace("t1", { error: true })).join()).toContain("error=false");
  });
  it("fails on a missing parent, another service, a wrong scope or a leaked secret", () => {
    expect(checkCollectorSpans(trace("t1", { parent: "" })).join()).toContain("child in the same trace");
    expect(checkCollectorSpans(trace("t1").replace(OTEL_LIVE.serviceName, "other")).join()).toContain("service other");
    expect(checkCollectorSpans(trace("t1").replace(OTEL_LIVE.namespace, "elsewhere")).join()).toContain("scope namespace");
    expect(checkCollectorSpans(trace("t1") + "\n" + OTEL_LIVE.secret).join()).toContain("secret");
  });
});

describe("live-services CI job", () => {
  const root = join(fileURLToPath(new URL("..", import.meta.url)), "..");
  const ci = readFileSync(join(root, ".github/workflows/live.yml"), "utf8");
  const job = (parse(ci) as any).jobs["live-services"];

  it("exists, pins the Loki image by digest, and grants no extra permissions", () => {
    expect(job).toBeDefined();
    expect(ci).toMatch(/grafana\/loki:[\d.]+@sha256:[0-9a-f]{64}/);
    expect(job.permissions ?? {}).toEqual({ contents: "read", deployments: "read" });
  });
  it("runs both live scripts after building", () => {
    const runs = job.steps.map((s: any) => s.run ?? "").join("\n");
    expect(runs).toContain("pnpm build");
    expect(runs).toContain("node live/loki-live.mjs");
    expect(runs).toContain("node live/github-live.mjs");
  });
  it("pins every action to a commit SHA", () => {
    for (const s of job.steps.filter((x: any) => x.uses)) expect(s.uses).toMatch(/@[0-9a-f]{40}$/);
  });
});

describe("otel-collector CI job", () => {
  const root = join(fileURLToPath(new URL("..", import.meta.url)), "..");
  const ci = readFileSync(join(root, ".github/workflows/live.yml"), "utf8");
  const job = (parse(ci) as any).jobs["otel-collector"];
  const runs = () => job.steps.map((s: any) => s.run ?? "").join("\n");
  it("exists with read-only permissions and a collector pinned by digest", () => {
    expect(job).toBeDefined();
    expect(job.permissions).toEqual({ contents: "read" });
    expect(ci).toMatch(/otel\/opentelemetry-collector-contrib:[\d.]+@sha256:[0-9a-f]{64}/);
  });
  it("builds, starts the collector with the file exporter config, then runs the script", () => {
    expect(runs()).toContain("pnpm build");
    expect(runs()).toContain("live/otel/collector.yaml");
    expect(runs()).toContain("node live/otel-live.mjs");
    expect(runs().indexOf("docker run")).toBeLessThan(runs().indexOf("node live/otel-live.mjs"));
  });
  it("pins every action to a commit SHA", () => {
    for (const s of job.steps.filter((x: any) => x.uses)) expect(s.uses).toMatch(/@[0-9a-f]{40}$/);
  });
  it("collector config exports to a file and accepts OTLP/HTTP", () => {
    const cfg = parse(readFileSync(join(root, "live/otel/collector.yaml"), "utf8")) as any;
    expect(cfg.exporters.file.path).toBe("/out/traces.json");
    expect(cfg.receivers.otlp.protocols.http.endpoint).toContain("4318");
    expect(cfg.service.pipelines.traces.exporters).toEqual(["file"]);
  });
});

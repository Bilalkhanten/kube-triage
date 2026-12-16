import { describe, expect, it } from "vitest";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { SpanStatusCode } from "@opentelemetry/api";
import { investigate, noopTracer, withSpan, type Connector } from "@kube-triage/core";
import { createTelemetry, telemetryEnabled } from "../src/index.js";

const scope = { namespace: "shop", from: "2026-01-01T00:00:00.000Z", to: "2026-01-01T01:00:00.000Z" };
const SECRET = "ghp_" + "a".repeat(36);

function memory() {
  const exporter = new InMemorySpanExporter();
  return { exporter, processor: new SimpleSpanProcessor(exporter) };
}

describe("telemetryEnabled", () => {
  it("is off without an endpoint, and when the SDK is disabled", () => {
    expect(telemetryEnabled({})).toBe(false);
    expect(telemetryEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: "  " })).toBe(false);
    expect(telemetryEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://c:4318", OTEL_SDK_DISABLED: "true" })).toBe(false);
  });
  it("is on with a general or traces endpoint", () => {
    expect(telemetryEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://c:4318" })).toBe(true);
    expect(telemetryEnabled({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://c:4318/v1/traces" })).toBe(true);
  });
});

describe("createTelemetry", () => {
  it("returns the no-op tracer and does nothing when no endpoint is set", async () => {
    const handle = createTelemetry({}, { serviceName: "t" });
    expect(handle.tracer).toBe(noopTracer);
    await expect(handle.shutdown()).resolves.toBeUndefined();
  });

  it("nests connector spans under the investigate span and sets the service name", async () => {
    const { exporter, processor } = memory();
    const handle = createTelemetry({}, { serviceName: "kube-triage-test", spanProcessor: processor });
    await investigate(scope, [{ name: "ok", collect: async () => [] }], { tracer: handle.tracer, now: new Date("2026-01-01T01:00:00Z") });
    const spans = exporter.getFinishedSpans();
    await handle.shutdown();
    const root = spans.find((s) => s.name === "kube-triage.investigate")!;
    const child = spans.find((s) => s.name === "kube-triage.connector.collect")!;
    expect(child.spanContext().traceId).toBe(root.spanContext().traceId);
    expect(child.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    expect(root.parentSpanContext).toBeUndefined();
    expect(root.resource.attributes["service.name"]).toBe("kube-triage-test");
  });

  it("produces one investigate span and one span per connector when enabled", async () => {
    const { exporter, processor } = memory();
    const handle = createTelemetry({}, { serviceName: "kube-triage-test", spanProcessor: processor });
    const ok: Connector = { name: "ok", collect: async () => [] };
    const bad: Connector = { name: "bad", collect: async () => { throw new Error(`token ${SECRET} rejected`); } };
    await investigate(scope, [ok, bad], { tracer: handle.tracer, now: new Date("2026-01-01T01:00:00Z") });
    const spans = exporter.getFinishedSpans();
    await handle.shutdown();
    expect(spans.map((s) => s.name).sort()).toEqual([
      "kube-triage.connector.collect",
      "kube-triage.connector.collect",
      "kube-triage.investigate",
    ]);
    expect(spans.find((s) => s.name === "kube-triage.investigate")?.attributes["kube_triage.namespace"]).toBe("shop");
    expect(JSON.stringify(spans.map((s) => [s.attributes, s.status, s.events]))).not.toContain(SECRET);
  });

  it("never exports a secret in any attribute, event or status message", async () => {
    const { exporter, processor } = memory();
    const handle = createTelemetry({}, { serviceName: "t", spanProcessor: processor });
    await expect(
      withSpan(handle.tracer, "work", { note: `using ${SECRET}` }, async (span) => {
        span.setAttribute("later", `again ${SECRET}`);
        throw new Error(`failed with ${SECRET}`);
      }),
    ).rejects.toThrow();
    const [span] = exporter.getFinishedSpans();
    await handle.shutdown();
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(JSON.stringify({ a: span?.attributes, s: span?.status, e: span?.events })).not.toContain(SECRET);
  });

  it("flushes through the exporter on shutdown and survives a failing shutdown", async () => {
    const exporter = new InMemorySpanExporter();
    const handle = createTelemetry({}, { serviceName: "t", exporter });
    await withSpan(handle.tracer, "x", {}, async () => 1);
    // The batch processor holds spans until flushed; shutdown flushes them to the exporter.
    expect(exporter.getFinishedSpans()).toHaveLength(0);
    let flushed: string[] = [];
    const original = exporter.shutdown.bind(exporter);
    exporter.shutdown = async () => {
      flushed = exporter.getFinishedSpans().map((s) => s.name);
      return original();
    };
    await handle.shutdown();
    expect(flushed).toEqual(["x"]);
    await expect(handle.shutdown()).resolves.toBeUndefined();
  });
});

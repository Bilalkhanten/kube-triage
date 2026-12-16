import { describe, expect, it } from "vitest";
import {
  investigate,
  withSpan,
  type Connector,
  type SpanAttributes,
  type Tracer,
} from "../src/index.js";

interface Recorded {
  name: string;
  parent?: string;
  attributes: SpanAttributes;
  error?: string;
  ended: boolean;
}

function recordingTracer(): { tracer: Tracer; spans: Recorded[] } {
  const spans: Recorded[] = [];
  const tracer: Tracer = {
    startSpan(name, attributes = {}, parent) {
      const rec: Recorded = { name, attributes: { ...attributes }, ended: false };
      if (parent) rec.parent = (parent as unknown as { recName: string }).recName;
      spans.push(rec);
      return {
        recName: name,
        setAttribute: (k, v) => void (rec.attributes[k] = v),
        recordError: (m) => void (rec.error = m),
        end: () => void (rec.ended = true),
      };
    },
  };
  return { tracer, spans };
}

const scope = { namespace: "shop", service: "checkout", from: "2026-01-01T00:00:00Z", to: "2026-01-01T01:00:00Z" };
const ok: Connector = { name: "fake-ok", collect: async () => [] };
const failing: Connector = {
  name: "fake-bad",
  collect: async () => {
    throw new Error("401 Authorization: Bearer abcdef0123456789abcdef password=hunter2");
  },
};

describe("investigation tracing", () => {
  it("records one investigation span and one span per connector, all ended", async () => {
    const { tracer, spans } = recordingTracer();
    await investigate(scope, [ok, failing], { tracer });
    expect(spans.map((s) => s.name).sort()).toEqual([
      "kube-triage.connector.collect",
      "kube-triage.connector.collect",
      "kube-triage.investigate",
    ]);
    expect(spans.every((s) => s.ended)).toBe(true);
    const root = spans.find((s) => s.name === "kube-triage.investigate")!;
    expect(root.attributes).toMatchObject({
      "kube_triage.namespace": "shop",
      "kube_triage.service": "checkout",
      "kube_triage.connector_errors": 1,
      "kube_triage.evidence_count": 0,
    });
    const bad = spans.find((s) => s.attributes["kube_triage.connector"] === "fake-bad")!;
    expect(bad.error).toBeDefined();
  });

  it("parents each connector span under the investigate span", async () => {
    const { tracer, spans } = recordingTracer();
    await investigate(scope, [ok, failing], { tracer });
    const children = spans.filter((s) => s.name === "kube-triage.connector.collect");
    expect(children).toHaveLength(2);
    for (const c of children) expect(c.parent).toBe("kube-triage.investigate");
    expect(spans.find((s) => s.name === "kube-triage.investigate")?.parent).toBeUndefined();
  });

  it("never lets a secret reach span attributes or error messages", async () => {
    const { tracer, spans } = recordingTracer();
    await investigate(scope, [failing], { tracer });
    const dump = JSON.stringify(spans);
    expect(dump).not.toContain("abcdef0123456789");
    expect(dump).not.toContain("hunter2");
  });

  it("redacts and caps string attributes handed to withSpan", async () => {
    const { tracer, spans } = recordingTracer();
    await withSpan(tracer, "t", { note: `token=sekrit ${"x".repeat(1000)}` }, async (span) => {
      span.setAttribute("later", "Bearer abcdefghijklmnop");
    });
    expect(String(spans[0]!.attributes["note"])).not.toContain("sekrit");
    expect(String(spans[0]!.attributes["note"]).length).toBeLessThan(260);
    expect(spans[0]!.attributes["later"]).not.toContain("abcdefghijklmnop");
  });

  it("is unaffected by a tracer that throws", async () => {
    const broken: Tracer = {
      startSpan: () => {
        throw new Error("collector down");
      },
    };
    const timeline = await investigate(scope, [ok], { tracer: broken });
    expect(timeline.scope.namespace).toBe("shop");
    const throwingSpan: Tracer = {
      startSpan: () => ({
        setAttribute: () => {
          throw new Error("x");
        },
        recordError: () => {
          throw new Error("x");
        },
        end: () => {
          throw new Error("x");
        },
      }),
    };
    await expect(investigate(scope, [ok, failing], { tracer: throwingSpan })).resolves.toBeDefined();
  });

  it("propagates the original error from withSpan", async () => {
    const { tracer, spans } = recordingTracer();
    await expect(withSpan(tracer, "t", {}, async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(spans[0]).toMatchObject({ error: "boom", ended: true });
  });

  it("works with no tracer (off by default)", async () => {
    await expect(investigate(scope, [ok])).resolves.toBeDefined();
  });
});

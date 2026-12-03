import { describe, expect, it } from "vitest";
import { EvidenceSchema, affectedWorkloads, groupByWorkload } from "../src/index.js";

const ev = (id: string, severity: "info" | "warning" | "critical", pod: string, workload?: { kind: string; name: string }) =>
  EvidenceSchema.parse({
    id,
    source: "kubernetes",
    kind: "k8s.pod.condition",
    observedAt: "2026-01-01T10:00:00Z",
    severity,
    summary: id,
    subject: { kind: "Pod", name: pod },
    ...(workload ? { workload } : {}),
  });

describe("groupByWorkload", () => {
  it("groups pods under their workload, worst first, and skips unresolved evidence", () => {
    const d = { kind: "Deployment", name: "checkout" };
    const groups = groupByWorkload([
      ev("a", "warning", "checkout-1", d),
      ev("b", "critical", "checkout-2", d),
      ev("c", "info", "checkout-2", d),
      ev("e", "info", "other-1", { kind: "StatefulSet", name: "db" }),
      ev("x", "critical", "orphan"),
    ]);
    expect(groups).toEqual([
      { kind: "Deployment", name: "checkout", evidenceIds: ["a", "b", "c"], pods: ["checkout-1", "checkout-2"], worst: "critical" },
      { kind: "StatefulSet", name: "db", evidenceIds: ["e"], pods: ["other-1"], worst: "info" },
    ]);
  });
});

describe("affectedWorkloads", () => {
  it("drops workloads whose evidence is all informational", () => {
    const groups = affectedWorkloads([
      ev("a", "warning", "checkout-1", { kind: "Deployment", name: "checkout" }),
      ev("e", "info", "db-0", { kind: "StatefulSet", name: "db" }),
    ]);
    expect(groups.map((g) => `${g.kind}/${g.name}`)).toEqual(["Deployment/checkout"]);
  });
});

import { describe, expect, it } from "vitest";
import { deriveHypotheses, type InvestigationScope } from "@kube-triage/core";
import { KubernetesConnector, type KubeReader } from "../src/index.js";

const scope: InvestigationScope = { namespace: "shop", service: "checkout", from: "2026-01-01T10:00:00Z", to: "2026-01-01T11:00:00Z" };

const pod = (name: string, nodeName: string | null) => ({ metadata: { name, labels: null }, spec: { nodeName }, status: { phase: "Running" } });
const node = (name: string, conditions: unknown[] | null) => ({ metadata: { name }, status: conditions === null ? null : { conditions } });
const cond = (type: string, status: string, extra: object = {}) => ({ type, status, ...extra });

const collect = (over: Partial<KubeReader>, s = scope) =>
  new KubernetesConnector({ reader: { listPods: async () => [], listEvents: async () => [], ...over } }).collect(s);

describe("node pressure", () => {
  it("reports True pressure conditions on nodes hosting the pods and feeds the hypothesis", async () => {
    const evidence = await collect({
      listPods: async () => [pod("checkout-1", "node-a")],
      listNodes: async () => [
        node("node-a", [cond("MemoryPressure", "True", { reason: "KubeletHasInsufficientMemory", lastTransitionTime: "2026-01-01T10:25:00Z" }), cond("DiskPressure", "False"), cond("Ready", "True")]),
      ],
    });
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({ kind: "k8s.node.pressure", tags: ["node-pressure"], severity: "warning", observedAt: "2026-01-01T10:25:00.000Z", subject: { kind: "Node", name: "node-a" } });
    expect(evidence[0]?.summary).toContain("MemoryPressure");
    expect(deriveHypotheses(evidence)[0]?.id).toBe("node-pressure");
  });

  it("reports each pressure type separately (memory, disk, PID)", async () => {
    const evidence = await collect({
      listPods: async () => [pod("checkout-1", "node-a")],
      listNodes: async () => [node("node-a", [cond("MemoryPressure", "True"), cond("DiskPressure", "True"), cond("PIDPressure", "True")])],
    });
    expect(evidence.map((e) => e.id).sort()).toEqual(["kubernetes:node:node-a:DiskPressure", "kubernetes:node:node-a:MemoryPressure", "kubernetes:node:node-a:PIDPressure"]);
  });

  it("ignores nodes that host none of the pods in scope, including pods of other services", async () => {
    const evidence = await collect({
      listPods: async () => [pod("checkout-1", "node-a"), pod("billing-1", "node-b")],
      listNodes: async () => [node("node-b", [cond("MemoryPressure", "True")]), node("node-c", [cond("DiskPressure", "True")])],
    });
    expect(evidence).toEqual([]);
  });

  it("ignores pods not yet scheduled, nodes without conditions, and pressure that began after the window", async () => {
    const evidence = await collect({
      listPods: async () => [pod("checkout-1", null), pod("checkout-2", "node-a"), pod("checkout-3", "node-b")],
      listNodes: async () => [node("node-a", [cond("MemoryPressure", "True", { lastTransitionTime: "2026-01-01T12:00:00Z" })]), node("node-b", null)],
    });
    expect(evidence).toEqual([]);
  });

  it("clamps pressure that began before the window into it", async () => {
    const evidence = await collect({
      listPods: async () => [pod("checkout-1", "node-a")],
      listNodes: async () => [node("node-a", [cond("DiskPressure", "True", { lastTransitionTime: "2025-12-01T00:00:00Z" })])],
    });
    expect(evidence[0]?.observedAt).toBe("2026-01-01T10:00:00.000Z");
  });

  it("keeps the rest of the evidence when nodes are forbidden or malformed", async () => {
    const pods = async () => [{ metadata: { name: "checkout-1" }, status: { containerStatuses: [{ name: "a", restartCount: 0, state: { waiting: { reason: "ImagePullBackOff" } } }] } }];
    const forbidden = await collect({
      listPods: pods,
      listNodes: async () => {
        throw new Error("forbidden: nodes is cluster scoped");
      },
    });
    const malformed = await collect({ listPods: pods, listNodes: async () => [{ nonsense: true }] });
    expect(forbidden.map((e) => e.tags[0])).toEqual(["image-pull-failure"]);
    expect(malformed.map((e) => e.tags[0])).toEqual(["image-pull-failure"]);
  });

  it("redacts secrets in condition reasons", async () => {
    const evidence = await collect({
      listPods: async () => [pod("checkout-1", "node-a")],
      listNodes: async () => [node("node-a", [cond("MemoryPressure", "True", { reason: "password=hunter2xyz" })])],
    });
    expect(JSON.stringify(evidence)).not.toContain("hunter2xyz");
  });
});

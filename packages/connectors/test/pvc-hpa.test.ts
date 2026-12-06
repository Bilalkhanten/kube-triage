import { describe, expect, it } from "vitest";
import { deriveHypotheses, type InvestigationScope } from "@kube-triage/core";
import { KubernetesConnector, type KubeReader } from "../src/index.js";

const scope: InvestigationScope = { namespace: "shop", service: "checkout", from: "2026-01-01T10:00:00Z", to: "2026-01-01T11:00:00Z" };

const pvc = (name: string, phase: string, created = "2026-01-01T10:10:00Z", extra: object = {}) => ({
  metadata: { name, creationTimestamp: created, labels: null },
  spec: { storageClassName: "fast" },
  status: { phase },
  ...extra,
});
const hpa = (name: string, max: number, current: number, desired: number, conditions: unknown[] | null = null) => ({
  metadata: { name },
  spec: { maxReplicas: max, scaleTargetRef: { kind: "Deployment", name } },
  status: { currentReplicas: current, desiredReplicas: desired, conditions },
});

const reader = (over: Partial<KubeReader>): KubeReader => ({ listPods: async () => [], listEvents: async () => [], ...over });
const collect = (over: Partial<KubeReader>, s = scope) => new KubernetesConnector({ reader: reader(over) }).collect(s);

describe("PersistentVolumeClaims", () => {
  it("reports a Pending claim of the service and feeds the pvc-pending hypothesis", async () => {
    const evidence = await collect({
      listPersistentVolumeClaims: async () => [pvc("data-checkout-0", "Pending"), pvc("data-checkout-1", "Bound"), pvc("data-billing-0", "Pending")],
    });
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({ kind: "k8s.pvc.pending", tags: ["pvc-pending"], severity: "warning", observedAt: "2026-01-01T10:10:00.000Z" });
    expect(evidence[0]?.summary).toContain("storage class fast");
    expect(deriveHypotheses(evidence)[0]?.id).toBe("pvc-pending");
  });

  it("ignores a claim created after the window and clamps an old one into it", async () => {
    const evidence = await collect({
      listPersistentVolumeClaims: async () => [pvc("checkout-late", "Pending", "2026-01-01T12:00:00Z"), pvc("checkout-old", "Pending", "2025-12-01T00:00:00Z")],
    });
    expect(evidence.map((e) => e.subject.name)).toEqual(["checkout-old"]);
    expect(evidence[0]?.observedAt).toBe("2026-01-01T10:00:00.000Z");
  });

  it("does not match a service name inside another word, and escapes it", async () => {
    const evidence = await collect({ listPersistentVolumeClaims: async () => [pvc("data-checkouts-0", "Pending")] }, { ...scope, service: "check.out" });
    expect(evidence).toEqual([]);
  });
});

describe("HorizontalPodAutoscalers", () => {
  it("reports an autoscaler at its maximum that still wants more", async () => {
    const evidence = await collect({ listHorizontalPodAutoscalers: async () => [hpa("checkout", 5, 5, 8)] });
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({ kind: "k8s.hpa.at-max", tags: ["hpa-maxed"], data: { maxReplicas: 5, currentReplicas: 5, desiredReplicas: 8 } });
    expect(deriveHypotheses(evidence)[0]?.id).toBe("hpa-maxed");
  });

  it("uses the ScalingLimited condition when present", async () => {
    const evidence = await collect({
      listHorizontalPodAutoscalers: async () => [
        hpa("checkout", 5, 4, 4, [{ type: "ScalingLimited", status: "True", reason: "TooManyReplicas", lastTransitionTime: "2026-01-01T10:30:00Z" }]),
      ],
    });
    expect(evidence[0]?.observedAt).toBe("2026-01-01T10:30:00.000Z");
  });

  it("stays quiet for an autoscaler with headroom, or at max but satisfied", async () => {
    const evidence = await collect({
      listHorizontalPodAutoscalers: async () => [hpa("checkout", 5, 3, 3), hpa("checkout-b", 5, 5, 5, [{ type: "ScalingLimited", status: "False", reason: "DesiredWithinRange" }])],
    });
    expect(evidence).toEqual([]);
  });

  it("skips autoscalers of other services", async () => {
    const evidence = await collect({ listHorizontalPodAutoscalers: async () => [hpa("billing", 2, 2, 4)] });
    expect(evidence).toEqual([]);
  });
});

describe("optional listings", () => {
  it("keeps the rest of the evidence when these listings are forbidden or malformed", async () => {
    const evidence = await collect({
      listPods: async () => [{ metadata: { name: "checkout-1" }, status: { containerStatuses: [{ name: "a", restartCount: 0, state: { waiting: { reason: "ImagePullBackOff" } } }] } }],
      listPersistentVolumeClaims: async () => {
        throw new Error("forbidden");
      },
      listHorizontalPodAutoscalers: async () => [{ nonsense: true }],
    });
    expect(evidence.map((e) => e.tags[0])).toEqual(["image-pull-failure"]);
  });

  it("redacts secrets in storage class names and messages", async () => {
    const evidence = await collect({ listPersistentVolumeClaims: async () => [{ ...pvc("data-checkout-0", "Pending"), spec: { storageClassName: "password=hunter2xyz" } }] });
    expect(JSON.stringify(evidence)).not.toContain("hunter2xyz");
  });
});

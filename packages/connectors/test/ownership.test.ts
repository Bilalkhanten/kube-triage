import { describe, expect, it } from "vitest";
import { groupByWorkload, type InvestigationScope } from "@kube-triage/core";
import { KubernetesConnector, type KubeReader } from "../src/index.js";

const scope: InvestigationScope = { namespace: "shop", from: "2026-01-01T10:00:00Z", to: "2026-01-01T11:00:00Z" };

const owned = (name: string, rs: string, waiting?: string) => ({
  metadata: { name, namespace: "shop", labels: { app: "checkout" }, ownerReferences: [{ kind: "ReplicaSet", name: rs, controller: true }] },
  status: {
    phase: "Pending",
    containerStatuses: [{ name: "app", restartCount: 0, state: waiting ? { waiting: { reason: waiting } } : {} }],
  },
});

// A bad rollout: the new ReplicaSet's pods cannot pull their image, the old ones are healthy.
const pods = [
  owned("checkout-7d-aaa", "checkout-7d", "ImagePullBackOff"),
  owned("checkout-7d-bbb", "checkout-7d", "ErrImagePull"),
  owned("checkout-5c-ccc", "checkout-5c"),
  {
    metadata: { name: "db-0", namespace: "shop", ownerReferences: [{ kind: "StatefulSet", name: "db", controller: true }] },
    status: { containerStatuses: [{ name: "pg", restartCount: 0, state: { waiting: { reason: "CreateContainerConfigError" } } }] },
  },
  { metadata: { name: "bare" }, status: { containerStatuses: [{ name: "x", restartCount: 0, state: { waiting: { reason: "ImagePullBackOff" } } }] } },
];
const replicaSets = [
  { metadata: { name: "checkout-7d", ownerReferences: [{ kind: "Deployment", name: "checkout", controller: true }] } },
  { metadata: { name: "checkout-5c", ownerReferences: [{ kind: "Deployment", name: "checkout", controller: true }] } },
];
const events = [
  { type: "Normal", reason: "ScalingReplicaSet", message: "Scaled up replica set checkout-7d to 2", lastTimestamp: "2026-01-01T10:05:00Z", involvedObject: { kind: "Deployment", name: "checkout" } },
];

const reader = (over: Partial<KubeReader> = {}): KubeReader => ({
  listPods: async () => pods,
  listEvents: async () => events,
  listReplicaSets: async () => replicaSets,
  ...over,
});

describe("ownership chain", () => {
  it("groups the failing pods of a bad rollout under the Deployment that rolled out", async () => {
    const evidence = await new KubernetesConnector({ reader: reader() }).collect(scope);
    const groups = groupByWorkload(evidence);
    const checkout = groups.find((g) => g.name === "checkout");
    expect(checkout).toMatchObject({ kind: "Deployment", worst: "critical", pods: ["checkout-7d-aaa", "checkout-7d-bbb"] });
    // The rollout event sits in the same group as the pods that failed after it.
    expect(evidence.find((e) => e.tags.includes("rollout"))?.workload).toEqual({ kind: "Deployment", name: "checkout" });
    expect(groups.find((g) => g.name === "db")).toMatchObject({ kind: "StatefulSet", pods: ["db-0"] });
    // A pod nobody owns stays ungrouped rather than guessed.
    expect(evidence.filter((e) => e.subject.name === "bare").every((e) => e.workload === undefined)).toBe(true);
  });

  it("falls back to the ReplicaSet when it has no Deployment owner", async () => {
    const evidence = await new KubernetesConnector({
      reader: reader({ listReplicaSets: async () => [{ metadata: { name: "checkout-7d" } }] }),
    }).collect(scope);
    expect(evidence.find((e) => e.subject.name === "checkout-7d-aaa")?.workload).toEqual({ kind: "ReplicaSet", name: "checkout-7d" });
  });

  it("keeps all other evidence when ReplicaSets cannot be listed", async () => {
    const evidence = await new KubernetesConnector({
      reader: reader({ listReplicaSets: async () => { throw new Error("forbidden"); } }),
    }).collect(scope);
    expect(evidence.some((e) => e.tags.includes("image-pull-failure"))).toBe(true);
    expect(evidence.find((e) => e.subject.name === "checkout-7d-aaa")?.workload).toBeUndefined();
  });

  it("works with readers that cannot list ReplicaSets at all", async () => {
    const { listReplicaSets: _unused, ...plain } = reader();
    const evidence = await new KubernetesConnector({ reader: plain }).collect(scope);
    expect(evidence.length).toBeGreaterThan(0);
  });
});

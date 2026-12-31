import { describe, expect, it } from "vitest";
import { investigate, type InvestigationScope } from "@kube-triage/core";
import { KubernetesConnector, type KubeReader } from "../src/index.js";
import { expectConnectorContract } from "./contract.js";

const scope: InvestigationScope = {
  namespace: "shop",
  service: "checkout",
  from: "2026-01-01T10:00:00Z",
  to: "2026-01-01T11:00:00Z",
};

const pods = [
  {
    metadata: { name: "checkout-abc", namespace: "shop", labels: { app: "checkout" } },
    status: {
      phase: "Running",
      startTime: "2026-01-01T09:00:00Z",
      conditions: [{ type: "Ready", status: "False", reason: "ContainersNotReady", lastTransitionTime: "2026-01-01T10:21:00Z" }],
      containerStatuses: [
        {
          name: "app",
          restartCount: 5,
          state: { waiting: { reason: "CrashLoopBackOff", message: "back-off 5m0s restarting failed container" } },
          lastState: { terminated: { reason: "OOMKilled", exitCode: 137, finishedAt: "2026-01-01T10:20:00Z" } },
        },
      ],
    },
  },
  {
    metadata: { name: "checkout-img", namespace: "shop", labels: { app: "checkout" } },
    status: {
      phase: "Pending",
      startTime: "2026-01-01T10:30:00Z",
      containerStatuses: [{ name: "app", restartCount: 0, state: { waiting: { reason: "ImagePullBackOff", message: "pull access denied" } } }],
    },
  },
  {
    metadata: { name: "checkout-pending", namespace: "shop" },
    status: {
      phase: "Pending",
      conditions: [{ type: "PodScheduled", status: "False", reason: "Unschedulable", message: "0/3 nodes are available: insufficient memory", lastTransitionTime: "2026-01-01T10:40:00Z" }],
    },
  },
  // Not part of the investigated service:
  {
    metadata: { name: "payments-1", namespace: "shop", labels: { app: "payments" } },
    status: { containerStatuses: [{ name: "app", restartCount: 9, state: { waiting: { reason: "CrashLoopBackOff" } } }] },
  },
  // Healthy pod of the service produces nothing:
  {
    metadata: { name: "checkout-ok", namespace: "shop", labels: { app: "checkout" } },
    status: { phase: "Running", conditions: [{ type: "Ready", status: "True" }], containerStatuses: [{ name: "app", restartCount: 0, state: {} }] },
  },
];

const events = [
  { type: "Warning", reason: "BackOff", message: "Back-off restarting failed container app in pod checkout-abc", count: 12, lastTimestamp: "2026-01-01T10:35:00Z", involvedObject: { kind: "Pod", name: "checkout-abc" } },
  { type: "Warning", reason: "FailedScheduling", message: "0/3 nodes are available", eventTime: "2026-01-01T10:40:00Z", involvedObject: { kind: "Pod", name: "checkout-pending" } },
  { type: "Normal", reason: "ScalingReplicaSet", message: "Scaled up replica set checkout-7d to 3", lastTimestamp: "2026-01-01T10:05:00Z", involvedObject: { kind: "Deployment", name: "checkout" } },
  { type: "Normal", reason: "Pulled", message: "Successfully pulled image", lastTimestamp: "2026-01-01T10:06:00Z", involvedObject: { kind: "Pod", name: "checkout-abc" } },
  { type: "Warning", reason: "BackOff", message: "old", lastTimestamp: "2026-01-01T08:00:00Z", involvedObject: { kind: "Pod", name: "checkout-abc" } },
  { type: "Warning", reason: "BackOff", message: "other service", lastTimestamp: "2026-01-01T10:35:00Z", involvedObject: { kind: "Pod", name: "payments-1" } },
  { type: "Warning", reason: "Failed", message: "Failed to pull image: password=hunter2", lastTimestamp: "2026-01-01T10:31:00Z", involvedObject: { kind: "Pod", name: "checkout-img" } },
];

function reader(overrides: Partial<KubeReader> = {}): KubeReader {
  return { listPods: async () => pods, listEvents: async () => events, ...overrides };
}

describe("KubernetesConnector", () => {
  it("satisfies the connector contract", async () => {
    await expectConnectorContract(new KubernetesConnector({ reader: reader() }), scope);
  });

  it("detects crash loops, OOM kills, image pull failures, unschedulable and not-ready pods", async () => {
    const evidence = await new KubernetesConnector({ reader: reader() }).collect(scope);
    const tagsFor = (id: string) => evidence.find((e) => e.id === id)?.tags;

    expect(tagsFor("kubernetes:pod:checkout-abc:app:waiting:CrashLoopBackOff")).toEqual(["crash-loop"]);
    expect(tagsFor("kubernetes:pod:checkout-abc:app:terminated:OOMKilled")).toEqual(["oom-killed"]);
    expect(tagsFor("kubernetes:pod:checkout-abc:app:restarts")).toEqual(["restarts"]);
    expect(tagsFor("kubernetes:pod:checkout-abc:not-ready")).toEqual(["not-ready"]);
    expect(tagsFor("kubernetes:pod:checkout-img:app:waiting:ImagePullBackOff")).toEqual(["image-pull-failure"]);
    expect(tagsFor("kubernetes:pod:checkout-pending:unschedulable")).toEqual(["unschedulable"]);
  });

  it("reports an OOM kill in the current terminated state even when lastState holds an older error exit", async () => {
    // Seen on a live cluster: between restarts state.terminated is OOMKilled while lastState is an earlier error.
    const racing = {
      metadata: { name: "hog-1", namespace: "shop", labels: { app: "hog" } },
      status: {
        containerStatuses: [
          {
            name: "app",
            restartCount: 2,
            state: { terminated: { reason: "OOMKilled", exitCode: 137, finishedAt: "2026-01-01T10:30:00Z" } },
            lastState: { terminated: { reason: "Error", exitCode: 137, finishedAt: "2026-01-01T10:25:00Z" } },
          },
        ],
      },
    };
    const evidence = await new KubernetesConnector({ reader: reader({ listPods: async () => [racing] }) }).collect({ ...scope, service: "hog" });
    const oom = evidence.find((e) => e.id === "kubernetes:pod:hog-1:app:terminated:OOMKilled");
    expect(oom?.tags).toEqual(["oom-killed"]);
    expect(oom?.observedAt).toBe("2026-01-01T10:30:00.000Z");
    expect(evidence.some((e) => e.id === "kubernetes:pod:hog-1:app:terminated:Error")).toBe(true);
  });

  it("uses the time the failure actually happened", async () => {
    const evidence = await new KubernetesConnector({ reader: reader() }).collect(scope);
    expect(evidence.find((e) => e.id.endsWith("terminated:OOMKilled"))?.observedAt).toBe("2026-01-01T10:20:00.000Z");
    expect(evidence.find((e) => e.id.endsWith("pending:unschedulable") || e.id.endsWith("checkout-pending:unschedulable"))?.observedAt).toBe(
      "2026-01-01T10:40:00.000Z",
    );
  });

  it("only includes the investigated service", async () => {
    const evidence = await new KubernetesConnector({ reader: reader() }).collect(scope);
    expect(evidence.some((e) => e.subject.name === "payments-1")).toBe(false);
    expect(evidence.some((e) => e.subject.name === "checkout-ok")).toBe(false);
  });

  it("keeps warnings and notable rollout events inside the window, drops the rest", async () => {
    const evidence = await new KubernetesConnector({ reader: reader() }).collect(scope);
    const events = evidence.filter((e) => e.kind === "k8s.event");
    const reasons = events.map((e) => e.summary);
    expect(reasons.some((s) => s.includes("ScalingReplicaSet"))).toBe(true);
    expect(reasons.some((s) => s.includes("Pulled"))).toBe(false); // uninteresting Normal event
    expect(reasons.some((s) => s.includes("old"))).toBe(false); // outside the window
    expect(reasons.some((s) => s.includes("other service"))).toBe(false);
    expect(events.find((e) => e.summary.includes("FailedScheduling"))?.tags).toEqual(["unschedulable"]);
    // Rollouts are tagged so they can be correlated with the problems that follow.
    expect(events.find((e) => e.summary.includes("ScalingReplicaSet"))?.tags).toEqual(["rollout"]);
  });

  it("keeps each rollout step, so a later one cannot hide the change that came before the problem", async () => {
    const scaledStep = (message: string, at: string) => ({ type: "Normal", reason: "ScalingReplicaSet", message, lastTimestamp: at, involvedObject: { kind: "Deployment", name: "checkout" } });
    // A bad rollout and its rollback: the Deployment reports every step under the same reason.
    const steps = [
      scaledStep("Scaled up replica set checkout-9f to 1 from 0", "2026-01-01T10:05:00Z"),
      scaledStep("Scaled down replica set checkout-9f to 0 from 1", "2026-01-01T10:25:00Z"),
    ];
    const failure = { type: "Warning", reason: "BackOff", message: "Back-off restarting failed container", lastTimestamp: "2026-01-01T10:07:00Z", involvedObject: { kind: "Pod", name: "checkout-9f-x" } };
    const connector = new KubernetesConnector({ reader: reader({ listPods: async () => [], listEvents: async () => [...steps, failure] }) });

    const timeline = await investigate(scope, [connector]);

    const rollouts = timeline.entries.filter((e) => e.tags.includes("rollout"));
    expect(rollouts.map((e) => e.observedAt)).toEqual(["2026-01-01T10:05:00.000Z", "2026-01-01T10:25:00.000Z"]);
    const change = timeline.hypotheses.find((h) => h.id === "recent-change");
    expect(change?.evidenceIds[0]).toBe(rollouts[0]?.id);
  });

  describe("repeated warnings", () => {
    const rollout = { type: "Normal", reason: "ScalingReplicaSet", message: "Scaled up replica set checkout-9f to 1 from 0", lastTimestamp: "2026-01-01T10:30:00Z", involvedObject: { kind: "Deployment", name: "checkout" } };
    const backOff = (over: Record<string, unknown>) => ({
      type: "Warning",
      reason: "BackOff",
      message: "Back-off restarting failed container",
      involvedObject: { kind: "Pod", name: "checkout-9f-x" },
      ...over,
    });
    const run = (events: unknown[]) =>
      investigate(scope, [new KubernetesConnector({ reader: reader({ listPods: async () => [], listEvents: async () => events }) })]);
    const warningsIn = (timeline: Awaited<ReturnType<typeof run>>) => timeline.entries.filter((e) => e.severity === "warning");

    it("places a warning where it started, so the rollout before a long-running failure is found", async () => {
      // Still repeating 25 minutes later, too long after the rollout to correlate with its latest time.
      const timeline = await run([rollout, backOff({ count: 40, firstTimestamp: "2026-01-01T10:32:00Z", lastTimestamp: "2026-01-01T10:59:00Z" })]);

      const [warning] = warningsIn(timeline);
      expect(warning?.observedAt).toBe("2026-01-01T10:32:00.000Z");
      expect(warning?.summary).toContain("(x40 from 2026-01-01T10:32:00.000Z to 2026-01-01T10:59:00.000Z)");
      expect(timeline.hypotheses.find((h) => h.id === "recent-change")?.evidenceIds).toContain(warning?.id);
    });

    it("places a warning that began before the window at its start and does not blame a later rollout", async () => {
      const timeline = await run([rollout, backOff({ count: 200, firstTimestamp: "2026-01-01T08:00:00Z", lastTimestamp: "2026-01-01T10:35:00Z" })]);

      const [warning] = warningsIn(timeline);
      expect(warning?.observedAt).toBe("2026-01-01T10:00:00.000Z");
      expect(warning?.summary).toContain("x200");
      expect(warning?.summary).toContain("began before this window");
      expect(timeline.hypotheses.some((h) => h.id === "recent-change")).toBe(false);
    });

    it("times newer-style series events the same way", async () => {
      const series = (lastObservedTime: string) => backOff({ eventTime: "2026-01-01T09:50:00.000000Z", series: { count: 9, lastObservedTime } });

      const [warning] = warningsIn(await run([series("2026-01-01T10:40:00.000000Z")]));
      expect(warning?.observedAt).toBe("2026-01-01T10:00:00.000Z");
      expect(warning?.summary).toContain("x9 from 2026-01-01T09:50:00.000Z to 2026-01-01T10:40:00.000Z");
      // Stopped before the window, so it is not evidence about it.
      expect(warningsIn(await run([series("2026-01-01T09:55:00.000000Z")]))).toEqual([]);
    });

    it("keeps the earliest start when several events report the same warning, in either order", async () => {
      const older = backOff({ count: 3, firstTimestamp: "2026-01-01T10:12:00Z", lastTimestamp: "2026-01-01T10:20:00Z" });
      const newer = backOff({ lastTimestamp: "2026-01-01T10:45:00Z" });
      for (const events of [
        [older, newer],
        [newer, older],
      ]) {
        const found = warningsIn(await run(events));
        expect(found).toHaveLength(1);
        expect(found[0]?.observedAt).toBe("2026-01-01T10:12:00.000Z");
        expect(found[0]?.summary).toContain("x4 from 2026-01-01T10:12:00.000Z to 2026-01-01T10:45:00.000Z");
        expect(found[0]?.tags).toEqual(["crash-loop"]);
      }
    });

    it("keeps a warning whose latest repeat arrived just after the window closed", async () => {
      const [warning] = warningsIn(await run([backOff({ count: 5, firstTimestamp: "2026-01-01T10:50:00Z", lastTimestamp: "2026-01-01T11:00:02Z" })]));
      expect(warning?.observedAt).toBe("2026-01-01T10:50:00.000Z");
    });
  });

  describe("a long crash loop seen only in pod status", () => {
    const rollout = { type: "Normal", reason: "ScalingReplicaSet", message: "Scaled up replica set checkout-9f to 1 from 0", lastTimestamp: "2026-01-01T10:30:00Z", involvedObject: { kind: "Deployment", name: "checkout" } };
    const failed = (finishedAt: string) => ({ terminated: { reason: "Error", exitCode: 1, finishedAt } });
    const crashLoop = { name: "app", restartCount: 8, state: { waiting: { reason: "CrashLoopBackOff" } }, lastState: failed("2026-01-01T10:36:00Z") };
    const crashPod = (startTime: string, container: unknown = crashLoop, ready = "False") => ({
      metadata: { name: "checkout-9f-x", labels: { app: "checkout" } },
      status: {
        phase: "Running",
        startTime,
        // It flapped to ready between crashes, so this is not when the trouble began either.
        conditions: [{ type: "Ready", status: ready, lastTransitionTime: "2026-01-01T10:36:00Z" }],
        containerStatuses: [container],
      },
    });
    const run = (pod: unknown, events: unknown[] = [rollout]) =>
      investigate(scope, [new KubernetesConnector({ reader: reader({ listPods: async () => [pod], listEvents: async () => events }) })]);
    const blamed = async (...args: Parameters<typeof run>) => (await run(...args)).hypotheses.some((h) => h.id === "recent-change");

    it("does not blame a rollout the pod predates", async () => {
      const timeline = await run(crashPod("2026-01-01T09:00:00Z"));
      const causes = timeline.hypotheses.map((h) => h.id);
      expect(causes).toContain("crash-loop");
      expect(causes).not.toContain("recent-change");
      expect(timeline.entries.find((e) => e.id.endsWith(":restarts"))?.earliestOnset).toBe("2026-01-01T09:00:00.000Z");
    });

    it("does not blame it when the pod is caught terminated or running between crashes", async () => {
      const terminated = { name: "app", restartCount: 8, state: failed("2026-01-01T10:36:00Z"), lastState: failed("2026-01-01T10:34:00Z") };
      const running = { name: "app", restartCount: 8, state: {}, lastState: failed("2026-01-01T10:36:00Z") };
      expect(await blamed(crashPod("2026-01-01T09:00:00Z", terminated))).toBe(false);
      expect(await blamed(crashPod("2026-01-01T09:00:00Z", running))).toBe(false);
    });

    it("still correlates a pod the rollout created", async () => {
      expect(await blamed(crashPod("2026-01-01T10:30:02Z"))).toBe(true);
    });

    it("correlates a new pod with the step that created it, not one later in the same rollout", async () => {
      const laterStep = { ...rollout, message: "Scaled down replica set checkout-7d to 0 from 1", lastTimestamp: "2026-01-01T10:30:20Z" };
      const timeline = await run(crashPod("2026-01-01T10:30:02Z"), [rollout, laterStep]);
      const change = timeline.hypotheses.find((h) => h.id === "recent-change");
      expect(timeline.entries.find((e) => e.id === change?.evidenceIds[0])?.observedAt).toBe("2026-01-01T10:30:00.000Z");
    });

    it("trusts a back-off event that shows an older pod began failing after the rollout", async () => {
      const backOff = { type: "Warning", reason: "BackOff", message: "Back-off restarting failed container", count: 9, firstTimestamp: "2026-01-01T10:32:00Z", lastTimestamp: "2026-01-01T10:40:00Z", involvedObject: { kind: "Pod", name: "checkout-9f-x" } };
      expect(await blamed(crashPod("2026-01-01T09:00:00Z"), [rollout, backOff])).toBe(true);
    });

    it("ignores old restarts of a container that has recovered", async () => {
      const recovered = { name: "app", restartCount: 8, state: {}, lastState: failed("2026-01-01T08:00:00Z") };
      const timeline = await run(crashPod("2026-01-01T07:00:00Z", recovered, "True"));
      expect(timeline.entries.some((e) => e.earliestOnset)).toBe(false);
    });

    it("dates a single restart by its termination", async () => {
      expect(await blamed(crashPod("2026-01-01T09:00:00Z", { ...crashLoop, restartCount: 1 }))).toBe(true);
    });
  });

  describe("a termination from before the window", () => {
    const window = { ...scope, service: undefined };
    const running = (name: string, lastState: unknown, restartCount = 1, ready = "True") => ({
      metadata: { name },
      status: {
        phase: "Running",
        startTime: "2025-10-01T00:00:00Z",
        conditions: [{ type: "Ready", status: ready, lastTransitionTime: "2026-01-01T10:22:00Z" }],
        containerStatuses: [{ name: "app", restartCount, state: { running: { startedAt: "2025-11-02T00:00:00Z" } }, lastState }],
      },
    });
    const oom = { terminated: { reason: "OOMKilled", exitCode: 137, finishedAt: "2025-11-02T00:00:00Z" } };
    const run = (pods: unknown[], events: unknown[] = []) =>
      investigate(window, [new KubernetesConnector({ reader: reader({ listPods: async () => pods, listEvents: async () => events }) })]);

    it("is shown as history and supports no cause", async () => {
      const timeline = await run([running("steady", oom, 5)]);
      expect(timeline.hypotheses).toEqual([]);
      expect(timeline.entries).toHaveLength(1);
      expect(timeline.entries[0]).toMatchObject({ kind: "k8s.pod.earlier-termination", severity: "info", tags: [], observedAt: "2025-11-02T00:00:00.000Z" });
      expect(timeline.entries[0]?.summary).toContain("OOMKilled, exit code 137");
      expect(timeline.entries[0]?.summary).toContain("restarts in total: 5");
    });

    it("does not stop a rollout being blamed for a failure that followed it", async () => {
      const rollout = { type: "Normal", reason: "ScalingReplicaSet", message: "Scaled up replica set new-1 to 1", lastTimestamp: "2026-01-01T10:20:00Z", involvedObject: { kind: "Deployment", name: "new" } };
      const broken = {
        metadata: { name: "new-1-x" },
        status: { phase: "Pending", startTime: "2026-01-01T10:21:00Z", containerStatuses: [{ name: "app", restartCount: 0, state: { waiting: { reason: "ImagePullBackOff" } } }] },
      };
      const timeline = await run([running("steady", oom), broken], [rollout]);
      expect(timeline.hypotheses.map((h) => h.id).sort()).toEqual(["image-pull-failure", "recent-change"]);
    });

    it("still reports that the pod is not ready now", async () => {
      const timeline = await run([running("steady", oom, 4, "False")]);
      expect(timeline.hypotheses.map((h) => h.id)).toEqual(["probe-failure"]);
    });

    it("says nothing about an old clean exit with few restarts", async () => {
      const clean = { terminated: { reason: "Completed", exitCode: 0, finishedAt: "2025-11-02T00:00:00Z" } };
      expect((await run([running("steady", clean)])).entries).toEqual([]);
    });

    it("keeps reporting a container that is still waiting to restart", async () => {
      const stuck = running("stuck", oom, 5, "False");
      stuck.status.containerStatuses[0]!.state = { waiting: { reason: "CrashLoopBackOff" } } as never;
      const causes = (await run([stuck])).hypotheses.map((h) => h.id);
      expect(causes).toContain("oom-killed");
      expect(causes).toContain("crash-loop");
    });
  });

  it("does not require a service filter", async () => {
    const evidence = await new KubernetesConnector({ reader: reader() }).collect({ ...scope, service: undefined });
    expect(evidence.some((e) => e.subject.name === "payments-1")).toBe(true);
  });

  it("accepts Date objects as returned by the official client", async () => {
    const withDates = [
      {
        metadata: { name: "checkout-d" },
        status: {
          containerStatuses: [
            {
              name: "app",
              restartCount: 1,
              state: {},
              lastState: { terminated: { reason: "OOMKilled", exitCode: 137, finishedAt: new Date("2026-01-01T10:20:00Z") } },
            },
          ],
        },
      },
    ];
    const evidence = await new KubernetesConnector({ reader: reader({ listPods: async () => withDates, listEvents: async () => [] }) }).collect(scope);
    expect(evidence[0]?.observedAt).toBe("2026-01-01T10:20:00.000Z");
  });

  it("accepts the nulls a real API server sends for unset fields", async () => {
    const realPods = [
      {
        metadata: { name: "checkout-n", namespace: "shop", labels: { app: "checkout" } },
        status: {
          phase: "Running",
          startTime: null,
          conditions: [{ type: "Ready", status: "False", reason: null, message: null, lastTransitionTime: null }],
          containerStatuses: [
            { name: "app", restartCount: 3, state: { waiting: { reason: "CrashLoopBackOff", message: null }, terminated: null }, lastState: { terminated: { reason: "OOMKilled", exitCode: 137, message: null, finishedAt: "2026-01-01T10:20:00Z" } } },
          ],
        },
      },
    ];
    const realEvents = [
      { type: "Warning", reason: "FailedMount", message: "MountVolume.SetUp failed", count: null, eventTime: null, firstTimestamp: "2026-01-01T10:32:00Z", lastTimestamp: "2026-01-01T10:32:30Z", metadata: { name: "e1", creationTimestamp: "2026-01-01T10:32:00Z" }, involvedObject: { kind: "Pod", name: "checkout-n", namespace: null } },
    ];
    const evidence = await new KubernetesConnector({ reader: reader({ listPods: async () => realPods, listEvents: async () => realEvents }) }).collect(scope);
    expect(evidence.some((e) => e.kind === "k8s.event" && e.summary.includes("FailedMount"))).toBe(true);
    expect(evidence.some((e) => e.tags?.includes("oom-killed"))).toBe(true);
  });

  it("fails loudly on a malformed API response instead of guessing", async () => {
    const bad = reader({ listPods: async () => [{ nope: true }] });
    await expect(new KubernetesConnector({ reader: bad }).collect(scope)).rejects.toThrow();
  });
});

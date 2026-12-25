import { ApiException } from "@kubernetes/client-node";
import { describe, expect, it } from "vitest";
import { investigate, type InvestigationScope } from "@kube-triage/core";
import { KubernetesConnector, type KubeReader } from "../src/index.js";

const scope: InvestigationScope = { namespace: "shop", from: "2026-01-01T10:00:00Z", to: "2026-01-01T11:00:00Z" };

const pod = {
  metadata: { name: "checkout-1" },
  status: { containerStatuses: [{ name: "a", restartCount: 0, state: { waiting: { reason: "ImagePullBackOff" } } }] },
};

const run = (over: Partial<KubeReader>) =>
  investigate(scope, [new KubernetesConnector({ reader: { listPods: async () => [pod], listEvents: async () => [], ...over } })]);

/** Shaped like the client library's real error: status in `code`, the API's Status object as a JSON string. */
const refusal = (code: number, message: string) =>
  new ApiException(code, "Unknown API Status Code!", JSON.stringify({ kind: "Status", message, code }), { "set-cookie": "session=abc123def" });

const fail = (error: Error) => async () => {
  throw error;
};

describe("optional Kubernetes lists that fail", () => {
  it("reports each failed list by name and keeps the other evidence", async () => {
    const timeline = await run({
      listReplicaSets: fail(new Error("Kubernetes API did not answer within 30000 ms (list replicasets)")),
      listPersistentVolumeClaims: fail(refusal(500, "etcd is unavailable")),
      listHorizontalPodAutoscalers: fail(refusal(403, "horizontalpodautoscalers is forbidden")),
      listNodes: fail(refusal(502, "bad gateway")),
    });
    expect(timeline.entries.map((e) => e.tags[0])).toEqual(["image-pull-failure"]);
    expect(timeline.errors).toEqual([]);
    expect(timeline.gaps?.map((g) => [g.source, g.kind])).toEqual(Array(4).fill(["kubernetes", "failed"]));
    const text = timeline.gaps?.map((g) => g.message).join("\n") ?? "";
    expect(text).toContain("Could not list ReplicaSets");
    expect(text).toContain("did not answer within 30000 ms");
    expect(text).toContain("Pending claims were not checked: HTTP 500: etcd is unavailable");
    expect(text).toContain("maximum were not checked: HTTP 403: horizontalpodautoscalers is forbidden");
    expect(text).toContain("node pressure was not checked: HTTP 502: bad gateway");
    // The library's message carries response headers; none of that is repeated.
    expect(text).not.toContain("abc123def");
    expect(text).not.toContain("Headers");
  });

  it("words a forbidden node list as a limitation, not a failure", async () => {
    const timeline = await run({ listNodes: fail(refusal(403, "nodes is forbidden")) });
    expect(timeline.gaps).toEqual([{ source: "kubernetes", kind: "limitation", message: expect.stringContaining("expected when RBAC is limited to namespaces") }]);
  });

  it("redacts secrets in the reason", async () => {
    const timeline = await run({ listPersistentVolumeClaims: fail(new Error("proxy refused, password=hunter2xyz")) });
    expect(timeline.gaps?.[0]?.message).toContain("proxy refused");
    expect(JSON.stringify(timeline)).not.toContain("hunter2xyz");
  });

  it("reports nothing when every list works or the reader does not offer it", async () => {
    expect((await run({})).gaps).toBeUndefined();
    expect((await run({ listReplicaSets: async () => [], listNodes: async () => [] })).gaps).toBeUndefined();
  });

  it("leaves a failure of the whole connector as one error, without gaps", async () => {
    const timeline = await run({ listPods: fail(refusal(403, "pods is forbidden")), listNodes: fail(refusal(403, "nodes is forbidden")) });
    expect(timeline.errors).toHaveLength(1);
    expect(timeline.gaps).toBeUndefined();
  });
});

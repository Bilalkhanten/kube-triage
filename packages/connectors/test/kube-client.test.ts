import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { investigate } from "@kube-triage/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createKubeReader, KubernetesConnector, type KubeReader } from "../src/kubernetes/index.js";

/** The real client library against a local stand-in for the API server. */
type Mode = "answer" | "silent" | "stall-body" | "forbid-optional";

let mode: Mode = "answer";
let requests: string[] = [];
let server: Server;
let dir: string;
let kubeconfigPath: string;

function respond(res: ServerResponse, url: string): void {
  if (mode === "silent") return;
  if (mode === "forbid-optional" && !/\/(pods|events)(\?|$)/.test(url)) {
    res.writeHead(403, { "content-type": "application/json" });
    res.end(JSON.stringify({ apiVersion: "v1", kind: "Status", status: "Failure", reason: "Forbidden", code: 403, message: `forbidden: ${url.split("/").pop()}` }));
    return;
  }
  const isLog = url.includes("/log");
  res.writeHead(200, { "content-type": isLog ? "text/plain" : "application/json" });
  if (mode === "stall-body") {
    res.write(isLog ? "partial" : '{"items":[');
    return;
  }
  res.end(isLog ? "a log line\n" : JSON.stringify({ apiVersion: "v1", kind: "List", metadata: {}, items: [] }));
}

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push(req.url ?? "");
    respond(res, req.url ?? "");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  dir = await mkdtemp(join(tmpdir(), "kube-triage-"));
  kubeconfigPath = join(dir, "config");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await writeFile(
    kubeconfigPath,
    JSON.stringify({
      apiVersion: "v1",
      kind: "Config",
      clusters: [{ name: "c", cluster: { server: url, "insecure-skip-tls-verify": true } }],
      users: [{ name: "u", user: { token: "test-token" } }],
      contexts: [{ name: "x", context: { cluster: "c", user: "u" } }],
      "current-context": "x",
    }),
  );
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

beforeEach(() => {
  mode = "answer";
  requests = [];
});

const logRequest = { namespace: "shop", pod: "p", container: "c", previous: false, tailLines: 10 };

const CALLS: Array<[string, (r: KubeReader, signal?: AbortSignal) => Promise<unknown>]> = [
  ["list pods", (r, s) => r.listPods("shop", s)],
  ["list events", (r, s) => r.listEvents("shop", s)],
  ["list replicasets", (r, s) => r.listReplicaSets!("shop", s)],
  ["list persistentvolumeclaims", (r, s) => r.listPersistentVolumeClaims!("shop", s)],
  ["list horizontalpodautoscalers", (r, s) => r.listHorizontalPodAutoscalers!("shop", s)],
  ["list nodes", (r, s) => r.listNodes!(s)],
  ["read pod log", (r, s) => r.readPodLog!(logRequest, s)],
];

const reader = (timeoutMs?: number) => createKubeReader({ kubeconfigPath, podLogs: true, ...(timeoutMs ? { timeoutMs } : {}) });

describe.each(CALLS)("%s", (what, call) => {
  it("returns the server's answer", async () => {
    await expect(call(reader(), new AbortController().signal)).resolves.toBeDefined();
    expect(requests).toHaveLength(1);
  });

  it.each(["silent", "stall-body"] as const)("gives up on a %s server", async (stall) => {
    mode = stall;
    await expect(call(reader(200))).rejects.toThrow(`did not answer within 200 ms (${what})`);
  });

  it("stops when the caller aborts", async () => {
    mode = "silent";
    const controller = new AbortController();
    const pending = call(reader(60_000), controller.signal);
    setTimeout(() => controller.abort(new Error("caller gave up")), 50);
    await expect(pending).rejects.toThrow("caller gave up");
  });
});

it("an API server that never answers is reported as a connector error", async () => {
  mode = "silent";
  const timeline = await investigate(
    { namespace: "shop", from: "2026-01-01T10:00:00Z", to: "2026-01-01T11:00:00Z" },
    [new KubernetesConnector({ reader: reader(200) })],
  );
  expect(timeline.errors).toEqual([{ source: "kubernetes", message: expect.stringContaining("did not answer within 200 ms") }]);
});

describe("refused optional lists, through the real client library", () => {
  it("reports the API server's status and message only, with nodes as a limitation", async () => {
    mode = "forbid-optional";
    const timeline = await investigate({ namespace: "shop", from: "2026-01-01T10:00:00Z", to: "2026-01-01T11:00:00Z" }, [
      new KubernetesConnector({ reader: createKubeReader({ kubeconfigPath }) }),
    ]);
    expect(timeline.errors).toEqual([]);
    expect(timeline.gaps?.map((g) => g.kind).sort()).toEqual(["failed", "failed", "failed", "limitation"]);
    expect(timeline.gaps?.map((g) => g.message).join("\n")).toContain("Pending claims were not checked: HTTP 403: forbidden: persistentvolumeclaims");
    expect(JSON.stringify(timeline.gaps)).not.toContain("content-type");
  });
});

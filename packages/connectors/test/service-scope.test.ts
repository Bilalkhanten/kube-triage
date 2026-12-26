import type { InvestigationScope } from "@kube-triage/core";
import { describe, expect, it } from "vitest";
import { LokiConnector } from "../src/loki/connector.js";
import { defaultChecks } from "../src/prometheus/checks.js";
import { PrometheusConnector } from "../src/prometheus/connector.js";
import { isServiceName, serviceNamePattern } from "../src/service.js";

const scope: InvestigationScope = {
  namespace: "shop",
  service: "api",
  from: "2026-01-01T10:00:00Z",
  to: "2026-01-01T11:00:00Z",
};

/** Prometheus and Loki anchor label regexes at both ends. */
const anchored = (pattern: string) => new RegExp(`^(?:${pattern})$`);

/** The pod matcher of a query, with the string escaping removed. */
const podRegex = (query: string) => anchored(JSON.parse(/pod=~("(?:[^"\\]|\\.)*")/.exec(query)![1]!) as string);

const OWN = ["api", "api-7d9f8b-x2k", "api-0"];
const OTHERS = ["apiserver", "apiserver-5c4-abc", "api2-0", "web-api-1"];

describe("service scope", () => {
  it("matches the service's own names and nothing that merely shares a prefix", () => {
    const pattern = anchored(serviceNamePattern("api"));
    for (const name of OWN) expect([name, isServiceName(name, "api"), pattern.test(name)]).toEqual([name, true, true]);
    for (const name of OTHERS) expect([name, isServiceName(name, "api"), pattern.test(name)]).toEqual([name, false, false]);
  });

  it("treats regex characters in the name literally", () => {
    const pattern = anchored(serviceNamePattern("a.b"));
    expect(pattern.test("a.b-1")).toBe(true);
    expect(pattern.test("axb-1")).toBe(false);
  });

  it("uses that rule in every default Prometheus check", () => {
    for (const check of defaultChecks(scope)) {
      const pods = podRegex(check.promql);
      expect(OWN.filter((n) => pods.test(n))).toEqual(OWN);
      expect(OTHERS.filter((n) => pods.test(n))).toEqual([]);
    }
  });

  it("uses that rule in the Loki query", async () => {
    let query = "";
    const fetchImpl = (async (input: URL) => {
      query = input.searchParams.get("query") ?? "";
      return new Response(JSON.stringify({ status: "success", data: { resultType: "streams", result: [] } }));
    }) as unknown as typeof fetch;
    await new LokiConnector({ baseUrl: "http://loki", fetch: fetchImpl }).collect(scope);
    const pods = podRegex(query);
    expect(OWN.filter((n) => pods.test(n))).toEqual(OWN);
    expect(OTHERS.filter((n) => pods.test(n))).toEqual([]);
  });

  describe("alerts", () => {
    const alerts: Record<string, Record<string, string>> = {
      ownPod: { pod: "api-7d9f8b-x2k" },
      ownDeploymentScrapedByExporter: { deployment: "api", pod: "kube-state-metrics-0", service: "kube-state-metrics" },
      ownStatefulSet: { statefulset: "api-db" },
      ownServiceLabel: { service: "api", pod: "gateway-1" },
      namespaceWide: {},
      unattributableJob: { service: "kube-state-metrics" },
      otherPod: { pod: "apiserver-5c4-abc" },
      otherDeployment: { deployment: "web", service: "kube-state-metrics" },
      otherDaemonSet: { daemonset: "log-shipper" },
    };

    const collect = async (service?: string) => {
      const fetchImpl = (async (input: URL) => {
        const data =
          input.pathname === "/api/v1/alerts"
            ? {
                alerts: Object.entries(alerts).map(([alertname, labels]) => ({
                  labels: { alertname, namespace: "shop", ...labels },
                  state: "firing",
                  activeAt: "2026-01-01T10:20:00Z",
                })),
              }
            : { resultType: "matrix", result: [] };
        return new Response(JSON.stringify({ status: "success", data }));
      }) as unknown as typeof fetch;
      const evidence = await new PrometheusConnector({ baseUrl: "http://prom", fetch: fetchImpl }).collect({ ...scope, service });
      return evidence.map((e) => e.id.split(":")[2]);
    };

    it("drops alerts that name only other workloads when a service is given", async () => {
      expect(await collect("api")).toEqual([
        "ownPod",
        "ownDeploymentScrapedByExporter",
        "ownStatefulSet",
        "ownServiceLabel",
        "namespaceWide",
        "unattributableJob",
      ]);
    });

    it("keeps every alert in the namespace without a service", async () => {
      expect(await collect(undefined)).toEqual(Object.keys(alerts));
    });
  });
});

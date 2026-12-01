#!/usr/bin/env node
// TEST DOUBLE, not Prometheus. It answers the three read-only endpoints kube-triage uses, with a
// canned story for namespace "shop" (pods named checkout-*): memory climbs to 97% of its limit,
// the container restarts, the CPU is throttled, and an alert fires. Any other namespace has no data.
// It exists so the CLI can be tried, and the README quickstart checked in CI, without a cluster.
//
//   node demo/fake-prometheus.mjs [port]      # default 19090
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? process.env.PORT ?? 19090);
const now = () => Math.floor(Date.now() / 1000);
const ago = (minutes) => now() - minutes * 60;
const POD = "checkout-7d9c6b-x2k4q";

const series = (rows) => rows.map(([minutesAgo, value]) => [ago(minutesAgo), String(value)]);
const matrix = (pod, rows) => ({ metric: { pod, namespace: "shop" }, values: series(rows) });

function rangeFor(query) {
  if (!/namespace="shop"/.test(query)) return [];
  if (query.includes("restarts_total")) return [matrix(POD, [[25, 0], [14, 0], [13, 2], [6, 5]])];
  if (query.includes("throttled_periods")) return [matrix(POD, [[25, 0.05], [12, 0.38], [8, 0.62]])];
  if (query.includes("working_set_bytes")) return [matrix(POD, [[25, 0.55], [18, 0.82], [15, 0.97]])];
  return [];
}

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const send = (body, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.method !== "GET") return send({ status: "error", errorType: "bad_data", error: "read-only test double" }, 405);

  if (url.pathname === "/api/v1/query_range") {
    return send({ status: "success", data: { resultType: "matrix", result: rangeFor(url.searchParams.get("query") ?? "") } });
  }
  if (url.pathname === "/api/v1/alerts") {
    return send({
      status: "success",
      data: {
        alerts: [
          {
            labels: { alertname: "CheckoutRestarting", namespace: "shop", pod: POD, severity: "critical" },
            annotations: { summary: "checkout is restarting repeatedly" },
            state: "firing",
            activeAt: new Date(ago(12) * 1000).toISOString(),
          },
        ],
      },
    });
  }
  return send({ status: "error", errorType: "not_found", error: "unknown endpoint" }, 404);
}).listen(port, "127.0.0.1", () => console.error(`fake prometheus (test double) on http://127.0.0.1:${port}`));

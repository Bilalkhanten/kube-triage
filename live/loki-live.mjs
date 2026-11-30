// Runs the Loki connector against a real Loki (started by CI). Pushes a few lines through Loki's
// push API (writing to the throwaway test instance, not through the connector), then reads them
// back with the connector. Usage: LOKI_URL=http://localhost:3100 node live/loki-live.mjs
import { LokiConnector } from "../packages/connectors/dist/index.js";
import { LOKI_LIVE, checkLokiEvidence } from "./assert-live.mjs";

const base = (process.env.LOKI_URL ?? "http://localhost:3100").replace(/\/+$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitReady(timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/ready`);
      if (res.ok) return;
    } catch {}
    await sleep(2000);
  }
  throw new Error("Loki did not become ready");
}

async function push(pod, lines) {
  const now = Date.now();
  const values = lines.map((line, i) => [`${(now - (lines.length - i) * 1000) * 1_000_000}`, line]);
  const res = await fetch(`${base}/loki/api/v1/push`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ streams: [{ stream: { namespace: LOKI_LIVE.namespace, pod }, values }] }),
  });
  if (res.status !== 204) throw new Error(`push for ${pod} returned HTTP ${res.status}: ${await res.text()}`);
}

function scope(service) {
  const to = new Date();
  return { namespace: LOKI_LIVE.namespace, ...(service ? { service } : {}), from: new Date(to.getTime() - 15 * 60_000).toISOString(), to: new Date(to.getTime() + 60_000).toISOString() };
}

await waitReady();
await push(LOKI_LIVE.pod, [
  "ERROR upstream timeout after 1500ms on request 101",
  "ERROR upstream timeout after 2300ms on request 202",
  "ERROR upstream timeout after 900ms on request 303",
  `ERROR login failed for service account token=${LOKI_LIVE.secret}`,
  "INFO healthy request served",
]);
await push(LOKI_LIVE.otherPod, ["FATAL worker crashed: out of memory"]);

const connector = new LokiConnector({ baseUrl: base });
let failures = [];
// Loki may take a moment before pushed lines are queryable: retry the main check for a while.
for (let attempt = 1; attempt <= 15; attempt++) {
  const evidence = await connector.collect(scope());
  failures = checkLokiEvidence(evidence);
  if (failures.length === 0) break;
  console.log(`attempt ${attempt}: ${failures.join("; ")}`);
  await sleep(2000);
}
if (failures.length === 0) {
  failures.push(...checkLokiEvidence(await connector.collect(scope("api")), { service: "api" }));
  failures.push(...checkLokiEvidence(await connector.collect(scope("nonexistent")), { service: "nonexistent" }));
}
if (failures.length > 0) {
  console.error("Loki live check FAILED:\n- " + failures.join("\n- "));
  process.exit(1);
}
console.log("Loki live check passed: errors grouped per pod, secret redacted, service scoping works.");

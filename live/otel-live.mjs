// Sends spans from the built CLI to a real OpenTelemetry Collector (started by CI, with a file
// exporter) and reads them back from the file it wrote. The CLI talks to a tiny local fake Loki, so
// no cluster is needed. Usage: OTEL_COLLECTOR_OUT=/path/to/traces.json node live/otel-live.mjs
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { OTEL_LIVE, checkCollectorSpans } from "./assert-live.mjs";

const out = process.env.OTEL_COLLECTOR_OUT ?? "/tmp/otel-out/traces.json";
const endpoint = process.env.OTEL_COLLECTOR_ENDPOINT ?? "http://127.0.0.1:4318";
const cli = fileURLToPath(new URL("../packages/cli/dist/bin.js", import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitCollector(timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await fetch(`${endpoint}/v1/traces`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      return;
    } catch {}
    await sleep(1000);
  }
  throw new Error("the collector did not accept connections");
}

// Fake Loki: `ok` answers with an empty result; `fail` answers with an error that mentions a secret.
let mode = "ok";
const loki = createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  if (mode === "ok") res.end(JSON.stringify({ status: "success", data: { resultType: "streams", result: [] } }));
  else {
    res.statusCode = 500;
    res.end(JSON.stringify({ status: "error", error: `backend failed token=${OTEL_LIVE.secret}` }));
  }
});
await new Promise((r) => loki.listen(0, "127.0.0.1", r));
const lokiUrl = `http://127.0.0.1:${loki.address().port}`;

function runCli() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, "investigate", "-n", OTEL_LIVE.namespace, "--no-kubernetes", "--loki-url", lokiUrl, "--json", "--no-color"], {
      env: { ...process.env, OTEL_EXPORTER_OTLP_ENDPOINT: endpoint, OTEL_SDK_DISABLED: "", KUBE_TRIAGE_DISABLE: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stderr }));
  });
}

async function readBack(expectConnectorError) {
  let failures = ["no spans file yet"];
  for (let attempt = 1; attempt <= 20; attempt++) {
    // The collector writes asynchronously, so poll for the file rather than assuming it is there.
    if (existsSync(out)) {
      failures = checkCollectorSpans(readFileSync(out, "utf8"), { expectConnectorError });
      if (failures.length === 0) return [];
    }
    await sleep(1000);
  }
  return failures;
}

let failures = [];
try {
  await waitCollector();
  const ok = await runCli();
  if (ok.code !== 0) failures.push(`CLI run against a healthy fake Loki exited ${ok.code}: ${ok.stderr.slice(0, 300)}`);
  else failures.push(...(await readBack(false)));

  if (failures.length === 0) {
    mode = "fail";
    const bad = await runCli();
    // Every source failed, so the CLI exits 2 by design; spans must still be exported.
    if (bad.code !== 2) failures.push(`CLI run against a failing fake Loki exited ${bad.code}, expected 2`);
    else failures.push(...(await readBack(true)));
  }
} finally {
  loki.close();
}
if (failures.length > 0) {
  console.error("OpenTelemetry collector live check FAILED:\n- " + failures.join("\n- "));
  process.exit(1);
}
console.log("OpenTelemetry collector live check passed: the CLI's spans reached a real collector, with no secret in them.");

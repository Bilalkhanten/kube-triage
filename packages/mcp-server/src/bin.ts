#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadRunbooks, summarizerFromEnv } from "@kube-triage/core";
import { buildConnectorsFromEnv } from "./connectors.js";
import { toolPermissionsFromEnv } from "./permissions.js";
import { createTelemetry } from "@kube-triage/otel";
import { createServer } from "./server.js";

// stdout carries the protocol, so diagnostics go to stderr only.
const connectors = buildConnectorsFromEnv(process.env);
if (connectors.length === 0) {
  process.stderr.write("error: nothing to investigate: enable Kubernetes or set PROMETHEUS_URL.\n");
  process.exit(1);
}
let summarizer;
try {
  summarizer = summarizerFromEnv(process.env);
} catch (err) {
  process.stderr.write(`error: ${(err as Error).message}\n`);
  process.exit(1);
}
const runbookDir = process.env["KUBE_TRIAGE_RUNBOOKS"];
const runbooks = runbookDir ? await loadRunbooks(runbookDir) : undefined;
const telemetry = createTelemetry(process.env, { serviceName: "kube-triage-mcp" });
process.once("SIGINT", () => void telemetry.shutdown().finally(() => process.exit(0)));
process.stdin.once("close", () => void telemetry.shutdown());
process.once("SIGTERM", () => void telemetry.shutdown().finally(() => process.exit(0)));
await createServer({ connectors, tracer: telemetry.tracer, ...(summarizer ? { summarizer } : {}), ...(runbooks ? { runbooks } : {}), tools: toolPermissionsFromEnv(process.env), now: () => new Date() }).connect(new StdioServerTransport());

#!/usr/bin/env node
import { createDefaultRegistry } from "@kube-triage/connectors";
import { loadRunbooks, summarizerFromEnv } from "@kube-triage/core";
import { createTelemetry } from "@kube-triage/otel";
import { buildApp } from "./app.js";
import { AuditLog } from "./audit.js";
import { ApiKeyAuthenticator } from "./auth.js";
import { createDb, migrate } from "./db.js";
import { purgeIncidents } from "./retention.js";

async function main(): Promise<void> {
  const env = process.env;
  const databaseUrl = env["DATABASE_URL"];
  if (!databaseUrl) throw new Error("DATABASE_URL is not set.");
  const authenticator = ApiKeyAuthenticator.fromEnv(env);
  // Off unless all KUBE_TRIAGE_LLM_* variables are set. Built first so a partial set stops startup.
  const summarizer = summarizerFromEnv(env);

  const handle = createDb(databaseUrl);
  const applied = await migrate(handle.pool);
  if (applied.length > 0) process.stdout.write(`applied migrations: ${applied.join(", ")}\n`);

  // Connectors come from the environment (and the pod's read-only service account), never from requests.
  const registry = createDefaultRegistry();
  const runbookDir = env["KUBE_TRIAGE_RUNBOOKS"];
  const runbooks = runbookDir ? await loadRunbooks(runbookDir) : undefined;
  // Tracing is off unless an OTLP endpoint is configured in the environment.
  const telemetry = createTelemetry(env, { serviceName: "kube-triage-api" });
  const app = buildApp({
    db: handle.db,
    tracer: telemetry.tracer,
    ...(summarizer ? { summarizer } : {}),
    authenticator,
    connectors: () => registry.connectorsFromEnv(env),
    ...(runbooks ? { runbooks } : {}),
    limits: {
      requestsPerMinute: positiveInt(env["KUBE_TRIAGE_RATE_LIMIT"], 120),
      anonymousRequestsPerMinute: positiveInt(env["KUBE_TRIAGE_ANON_RATE_LIMIT"], 30),
      maxConcurrentInvestigations: positiveInt(env["KUBE_TRIAGE_MAX_CONCURRENT"], 4),
    },
    trustProxy: env["KUBE_TRIAGE_TRUST_PROXY"] === "1",
    logger: true,
  });

  // Incidents are kept forever unless a retention period is set. The audit log is never purged.
  const retentionDays = positiveInt(env["KUBE_TRIAGE_RETENTION_DAYS"], 0);
  let purgeTimer: NodeJS.Timeout | undefined;
  if (retentionDays > 0) {
    const audit = new AuditLog(handle.db);
    const purge = () =>
      purgeIncidents(handle.db, audit, new Date(Date.now() - retentionDays * 86_400_000)).catch((e: unknown) =>
        app.log.error({ err: e instanceof Error ? e.message : String(e) }, "retention purge failed"),
      );
    void purge();
    purgeTimer = setInterval(purge, 86_400_000);
    purgeTimer.unref();
  }

  const shutdown = async () => {
    if (purgeTimer) clearInterval(purgeTimer);
    await app.close();
    await telemetry.shutdown();
    await handle.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  // Loopback by default. The Helm chart opts in to 0.0.0.0 explicitly.
  await app.listen({ host: env["HOST"] ?? "127.0.0.1", port: Number(env["PORT"] ?? 8080) });
}

function positiveInt(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`Expected a non-negative integer but got "${value}".`);
  return n;
}

main().catch((error: unknown) => {
  process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});

import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import type { Connector, Evidence } from "@kube-triage/core";
import { createTelemetry } from "@kube-triage/otel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiKeyAuthenticator, buildApp, generateKey } from "../src/index.js";
import { createTestDb, DATABASE_URL, type TestDb } from "./helpers.js";

const SECRET = "ghp_" + "b".repeat(36);
const NOW = new Date("2026-03-01T12:00:00.000Z");
const key = generateKey();
const as = { authorization: `Bearer ${key.token}` };

const failing: Connector = {
  name: "failing",
  collect: async (): Promise<Evidence[]> => {
    throw new Error(`token ${SECRET} rejected`);
  },
};

describe.skipIf(!DATABASE_URL)("API tracing", () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(async () => {
    await t.drop();
  });

  const appWith = (tracer?: ReturnType<typeof createTelemetry>["tracer"]) =>
    buildApp({
      db: t.db,
      authenticator: new ApiKeyAuthenticator([{ id: "oncall", sha256: key.sha256, role: "investigator" }]),
      connectors: () => [failing],
      now: () => NOW,
      ...(tracer ? { tracer } : {}),
    });
  const post = (app: ReturnType<typeof buildApp>) =>
    app.inject({ method: "POST", url: "/v1/investigations", headers: as, payload: { namespace: "shop", service: "checkout" } });

  it("exports spans for a posted investigation, with no secret in them", async () => {
    const exporter = new InMemorySpanExporter();
    const telemetry = createTelemetry({}, { serviceName: "kube-triage-api-test", spanProcessor: new SimpleSpanProcessor(exporter) });
    const app = appWith(telemetry.tracer);
    const res = await post(app);
    expect(res.statusCode).toBe(201);
    const spans = exporter.getFinishedSpans();
    expect(spans.map((s) => s.name).sort()).toEqual(["kube-triage.connector.collect", "kube-triage.investigate"]);
    expect(spans.find((s) => s.name === "kube-triage.investigate")?.attributes["kube_triage.namespace"]).toBe("shop");
    expect(JSON.stringify(spans.map((s) => [s.attributes, s.status, s.events]))).not.toContain(SECRET);
    await app.close();
    await telemetry.shutdown();
  });

  it("produces no spans and still works when tracing is not configured", async () => {
    const telemetry = createTelemetry({}, { serviceName: "kube-triage-api-test" });
    const app = appWith(telemetry.tracer);
    expect((await post(app)).statusCode).toBe(201);
    const bare = appWith();
    expect((await post(bare)).statusCode).toBe(201);
    await app.close();
    await bare.close();
    await telemetry.shutdown();
  });
});

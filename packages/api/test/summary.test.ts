import type { FastifyInstance } from "fastify";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EvidenceSchema, summarizerFromEnv, type Connector } from "@kube-triage/core";
import { ApiKeyAuthenticator, buildApp, generateKey } from "../src/index.js";
import { createTestDb, DATABASE_URL, type TestDb } from "./helpers.js";

const NOW = new Date("2026-01-01T11:00:00Z");
const LLM_KEY = "test-llm-key-not-a-secret";

const connector: Connector = {
  name: "kubernetes",
  collect: async () => [
    EvidenceSchema.parse({
      id: "k1",
      source: "kubernetes",
      kind: "k8s.pod.container-terminated",
      observedAt: "2026-01-01T10:40:00Z",
      severity: "critical",
      summary: "Container app in checkout-abc was OOMKilled, password=hunter2",
      subject: { kind: "Pod", name: "checkout-abc", namespace: "shop" },
      tags: ["oom-killed"],
      data: { raw: "only-in-raw-data" },
    }),
  ],
};

describe.skipIf(!DATABASE_URL)("HTTP API AI summary", () => {
  let t: TestDb;
  let provider: Server;
  let providerUrl: string;
  let status = 200;
  let statements: unknown[] = [];
  const bodies: string[] = [];
  const investigator = generateKey();
  const admin = generateKey();
  const as = (key: { token: string }) => ({ authorization: `Bearer ${key.token}` });
  const apps: FastifyInstance[] = [];

  const appWith = (env: NodeJS.ProcessEnv) => {
    const summarizer = summarizerFromEnv(env);
    const app = buildApp({
      db: t.db,
      authenticator: new ApiKeyAuthenticator([
        { id: "oncall", sha256: investigator.sha256, role: "investigator" },
        { id: "ops", sha256: admin.sha256, role: "admin" },
      ]),
      connectors: () => [connector],
      ...(summarizer ? { summarizer } : {}),
      now: () => NOW,
    });
    apps.push(app);
    return app;
  };
  const enabled = () => appWith({ KUBE_TRIAGE_LLM_URL: providerUrl, KUBE_TRIAGE_LLM_API_KEY: LLM_KEY, KUBE_TRIAGE_LLM_MODEL: "m" });

  const create = (app: FastifyInstance) => app.inject({ method: "POST", url: "/v1/investigations", headers: as(investigator), payload: { namespace: "shop" } });
  const read = async (app: FastifyInstance, id: string) => (await app.inject({ method: "GET", url: `/v1/incidents/${id}`, headers: as(investigator) })).json();
  const stored = async (id: string) => (await t.pool.query("select ai_summary from incidents where id = $1", [id])).rows[0].ai_summary;
  const auditDetail = async (app: FastifyInstance, id: string) => {
    const entries = (await app.inject({ method: "GET", url: "/v1/audit", headers: as(admin) })).json().entries as Array<{ detail: Record<string, unknown> }>;
    return entries.find((e) => e.detail["incidentId"] === id)?.detail;
  };

  beforeAll(async () => {
    t = await createTestDb();
    provider = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        bodies.push(body);
        res.writeHead(status, { "content-type": "application/json" });
        res.end(status === 200 ? JSON.stringify({ choices: [{ message: { content: JSON.stringify({ statements }) } }] }) : "internal detail from provider");
      });
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    providerUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1/chat/completions`;
  });
  beforeEach(() => {
    status = 200;
    statements = [
      { text: "The container ran out of memory, token=abc123def456.", evidenceIds: ["k1"] },
      { text: "Invented.", evidenceIds: ["nope"] },
    ];
    bodies.length = 0;
  });
  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    await t.drop();
  });

  it("stores the cited statements, marked unverified and redacted, and serves them again", async () => {
    const app = enabled();
    const res = await create(app);
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.aiSummary.unverified).toBe(true);
    expect(body.aiSummary.statements).toHaveLength(1);
    expect(body.aiSummary.statements[0].evidenceIds).toEqual(["k1"]);
    expect(res.body).not.toContain("abc123def456");
    expect(body.aiSummaryError).toBeUndefined();
    expect(await stored(body.id)).toEqual(body.aiSummary);
    expect((await read(app, body.id)).aiSummary).toEqual(body.aiSummary);
    expect(await auditDetail(app, body.id)).toMatchObject({ aiSummary: "ok" });

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toContain("hunter2");
    expect(bodies[0]).not.toContain("only-in-raw-data");
  });

  it("sends nothing and stores nothing when it is off", async () => {
    const app = appWith({});
    const body = (await create(app)).json();
    expect(body.aiSummary).toBeUndefined();
    expect(body.aiSummaryError).toBeUndefined();
    expect(await stored(body.id)).toBeNull();
    expect((await read(app, body.id)).aiSummary).toBeUndefined();
    expect(await auditDetail(app, body.id)).not.toHaveProperty("aiSummary");
    expect(bodies).toHaveLength(0);
  });

  it("still stores the incident when the provider fails, without leaking its reply or the key", async () => {
    status = 500;
    const app = enabled();
    const res = await create(app);
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.aiSummaryError).toBe("the AI provider returned HTTP 500");
    expect(body.aiSummary).toBeUndefined();
    expect(body.timeline.hypotheses[0].id).toBe("oom-killed");
    expect(res.body).not.toContain("internal detail");
    expect(res.body).not.toContain(LLM_KEY);
    expect(await stored(body.id)).toBeNull();
    expect((await read(app, body.id)).aiSummaryError).toBeUndefined();
    expect(await auditDetail(app, body.id)).toMatchObject({ aiSummary: "error" });
  });

  it("stores no summary when nothing the provider says cites real evidence", async () => {
    statements = [{ text: "Invented.", evidenceIds: ["nope"] }];
    const app = enabled();
    const body = (await create(app)).json();
    expect(body.aiSummary).toBeUndefined();
    expect(body.aiSummaryError).toBeUndefined();
    expect(await stored(body.id)).toBeNull();
    expect(await auditDetail(app, body.id)).toMatchObject({ aiSummary: "empty" });
  });
});

import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { EvidenceSchema, TimelineSchema, parseRunbook, type Connector, type InvestigationScope, type Runbook, type Summarizer } from "@kube-triage/core";
import { createServer } from "../src/index.js";

const NOW = new Date("2026-01-01T11:00:00Z");

function evidence() {
  return EvidenceSchema.parse({
    id: "k1",
    source: "kubernetes",
    kind: "k8s.pod.container-terminated",
    observedAt: "2026-01-01T10:20:00Z",
    severity: "critical",
    summary: "Container app in checkout-abc was OOMKilled (exit code 137)",
    subject: { kind: "Pod", name: "checkout-abc", namespace: "shop" },
    tags: ["oom-killed"],
  });
}

function spy(name: string, collect: (scope: InvestigationScope) => Promise<ReturnType<typeof evidence>[]>) {
  const scopes: InvestigationScope[] = [];
  const connector: Connector = {
    name,
    collect: async (scope) => {
      scopes.push(scope);
      return collect(scope);
    },
  };
  return { connector, scopes };
}

async function connect(connectors: Connector[], runbooks?: Runbook[], summarizer?: Summarizer) {
  const server = createServer({ connectors, ...(runbooks ? { runbooks } : {}), ...(summarizer ? { summarizer } : {}), now: () => NOW });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(serverT), client.connect(clientT)]);
  return client;
}

function text(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = result.content as { type: string; text: string }[];
  return content.map((c) => c.text).join("\n");
}

describe("kube-triage MCP server", () => {
  it("lists exactly one read-only tool", async () => {
    const client = await connect([spy("kubernetes", async () => []).connector]);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["investigate"]);
    expect(tools[0]?.annotations?.readOnlyHint).toBe(true);
    expect(tools[0]?.annotations?.destructiveHint).toBe(false);
  });

  it("returns the timeline with likely causes for a valid scope", async () => {
    const k = spy("kubernetes", async () => [evidence()]);
    const client = await connect([k.connector]);
    const result = await client.callTool({ name: "investigate", arguments: { namespace: "shop", service: "checkout", since: "1h" } });
    expect(result.isError).toBeFalsy();
    const timeline = TimelineSchema.parse(JSON.parse(text(result)));
    expect(timeline.entries).toHaveLength(1);
    expect(timeline.hypotheses[0]?.title).toMatch(/memory/i);
    expect(k.scopes[0]).toMatchObject({
      namespace: "shop",
      service: "checkout",
      from: "2026-01-01T10:00:00.000Z",
      to: "2026-01-01T11:00:00.000Z",
    });
  });

  it("lists matching runbooks next to the likely causes only when runbooks are configured", async () => {
    const oom = parseRunbook("---\ntitle: Container is running out of memory\nhypotheses: oom-killed\n---\nSteps", "oom-killed");
    const k = spy("kubernetes", async () => [evidence()]);

    const withBooks = await connect([k.connector], [oom]);
    const a = JSON.parse(text(await withBooks.callTool({ name: "investigate", arguments: { namespace: "shop" } })));
    expect(a.runbooks).toEqual([{ hypothesisId: "oom-killed", id: "oom-killed", title: "Container is running out of memory" }]);
    expect(JSON.stringify(a)).not.toContain("Steps"); // references only, never bodies

    const without = await connect([k.connector]);
    const b = JSON.parse(text(await without.callTool({ name: "investigate", arguments: { namespace: "shop" } })));
    expect(b.runbooks).toBeUndefined();
  });

  it("lists affected workloads next to the timeline", async () => {
    const k = spy("kubernetes", async () => [{ ...evidence(), workload: { kind: "Deployment", name: "checkout" } }]);
    const client = await connect([k.connector]);
    const out = JSON.parse(text(await client.callTool({ name: "investigate", arguments: { namespace: "shop" } })));
    expect(out.workloads).toHaveLength(1);
    expect(out.workloads[0]).toMatchObject({ kind: "Deployment", name: "checkout", worst: "critical" });
    const plain = JSON.parse(text(await (await connect([spy("kubernetes", async () => [evidence()]).connector])).callTool({ name: "investigate", arguments: { namespace: "shop" } })));
    expect(plain.workloads).toEqual([]);
  });

  it("defaults the window to 30 minutes", async () => {
    const k = spy("kubernetes", async () => []);
    const client = await connect([k.connector]);
    await client.callTool({ name: "investigate", arguments: { namespace: "shop" } });
    expect(k.scopes[0]?.from).toBe("2026-01-01T10:30:00.000Z");
  });

  it.each([
    [{ namespace: "Shop; DROP" }],
    [{ namespace: 'a"}or{x="1' }],
    [{ namespace: "shop", service: "../etc" }],
    [{ namespace: "shop", since: "soon" }],
    [{ namespace: "shop", since: "8d" }],
    [{ namespace: "shop", since: "0m" }],
  ])("rejects invalid input %j without calling a connector", async (args) => {
    const k = spy("kubernetes", async () => [evidence()]);
    const client = await connect([k.connector]);
    const result = await client.callTool({ name: "investigate", arguments: args });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("investigate failed");
    expect(k.scopes).toHaveLength(0);
  });

  it("returns a partial timeline, with redacted errors, when a connector fails", async () => {
    const good = spy("kubernetes", async () => [evidence()]);
    const bad = spy("prometheus", async () => {
      throw new Error("query failed: Authorization: Bearer abcdef0123456789abcdef0123456789");
    });
    const client = await connect([good.connector, bad.connector]);
    const result = await client.callTool({ name: "investigate", arguments: { namespace: "shop" } });
    expect(result.isError).toBeFalsy();
    const timeline = TimelineSchema.parse(JSON.parse(text(result)));
    expect(timeline.entries).toHaveLength(1);
    expect(timeline.errors).toHaveLength(1);
    expect(timeline.errors[0]?.source).toBe("prometheus");
    expect(text(result)).not.toContain("abcdef0123456789abcdef0123456789");
  });

  it("redacts secrets in evidence returned to the client", async () => {
    const leaky = spy("kubernetes", async () => [
      EvidenceSchema.parse({
        ...evidence(),
        id: "k2",
        summary: "env dump password=hunter2hunter2 token: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop",
        data: { password: "hunter2hunter2" },
      }),
    ]);
    const client = await connect([leaky.connector]);
    const result = await client.callTool({ name: "investigate", arguments: { namespace: "shop" } });
    expect(text(result)).not.toContain("hunter2hunter2");
    expect(text(result)).not.toContain("eyJhbGciOiJIUzI1NiJ9");
  });
});

describe("tracing", () => {
  it("records spans for a tool call when given a tracer", async () => {
    const names: string[] = [];
    const tracer = {
      startSpan: (name: string) => {
        names.push(name);
        return { setAttribute: () => undefined, recordError: () => undefined, end: () => undefined };
      },
    };
    const server = createServer({ connectors: [spy("kubernetes", async () => []).connector], tracer, now: () => NOW });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0.0.0" });
    await Promise.all([server.connect(serverT), client.connect(clientT)]);
    await client.callTool({ name: "investigate", arguments: { namespace: "shop" } });
    expect(names).toContain("kube-triage.investigate");
    expect(names).toContain("kube-triage.connector.collect");
  });
});

describe("AI summary in the investigate result", () => {
  const call = async (summarizer?: Summarizer) => {
    const client = await connect([spy("kubernetes", async () => [evidence()]).connector], undefined, summarizer);
    const result = await client.callTool({ name: "investigate", arguments: { namespace: "shop" } });
    return JSON.parse(text(result)) as Record<string, unknown>;
  };

  it("is absent by default", async () => {
    const out = await call();
    expect(out["aiSummary"]).toBeUndefined();
    expect(out["aiSummaryError"]).toBeUndefined();
  });

  it("is included, marked unverified, only for cited evidence", async () => {
    const out = await call({
      summarize: async () => ({ statements: [{ text: "Out of memory.", evidenceIds: ["k1"] }, { text: "Invented", evidenceIds: ["zzz"] }] }),
    });
    expect(out["aiSummary"]).toEqual({ unverified: true, statements: [{ text: "Out of memory.", evidenceIds: ["k1"] }] });
  });

  it("leaves the timeline intact and reports a redacted error when the provider fails", async () => {
    const plain = await call();
    const out = await call({ summarize: async () => { throw new Error("down password=hunter2hunter2"); } });
    const { aiSummaryError, ...rest } = out;
    expect(rest).toEqual(plain);
    expect(String(aiSummaryError)).toContain("down");
    expect(String(aiSummaryError)).not.toContain("hunter2hunter2");
  });
});


describe("evidence gaps", () => {
  it("are part of the investigate result, redacted", async () => {
    const connector: Connector = {
      name: "kubernetes",
      collect: async (_scope, options) => {
        options?.reportGap?.({ kind: "failed", message: "Could not list nodes: password=hunter2xyz" });
        return [evidence()];
      },
    };
    const client = await connect([connector]);
    const body = text(await client.callTool({ name: "investigate", arguments: { namespace: "shop" } }));
    const parsed = JSON.parse(body);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.gaps).toEqual([{ source: "kubernetes", kind: "failed", message: expect.stringContaining("Could not list nodes") }]);
    expect(body).not.toContain("hunter2xyz");
  });
});

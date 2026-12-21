import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { EvidenceSchema, createLlmSummarizer, llmConfigFromEnv, summarizeTimeline, summarizerFromEnv, type Timeline } from "../src/index.js";

const KEY = "sk-test-key-123456";
const SECRET_IN_DATA = "hunter2-very-secret";

const timeline: Timeline = {
  scope: { namespace: "shop", from: "2026-01-01T10:00:00.000Z", to: "2026-01-01T11:00:00.000Z" },
  entries: [
    EvidenceSchema.parse({
      id: "e1",
      source: "kubernetes",
      kind: "k8s.pod.container-terminated",
      observedAt: "2026-01-01T10:20:00Z",
      severity: "critical",
      summary: "Container app was OOMKilled password=hunter2-very-secret",
      subject: { kind: "Pod", name: "checkout-abc", namespace: "shop" },
      data: { raw: SECRET_IN_DATA },
      tags: ["oom-killed"],
    }),
  ],
  hypotheses: [],
  errors: [],
} as unknown as Timeline;

interface Seen { method?: string; auth?: string; body: string }
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
});

async function serve(handler: (seen: Seen) => { status?: number; body?: string; delayMs?: number; headers?: Record<string, string> }) {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const s: Seen = { method: req.method, auth: req.headers.authorization, body };
      seen.push(s);
      const r = handler(s);
      setTimeout(() => {
        res.writeHead(r.status ?? 200, { "content-type": "application/json", ...r.headers });
        res.end(r.body ?? "");
      }, r.delayMs ?? 0);
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`;
  return { url, seen };
}

const reply = (content: unknown) => JSON.stringify({ choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) } }] });

describe("llmConfigFromEnv", () => {
  it("is off when nothing is set", () => {
    expect(llmConfigFromEnv({})).toBeUndefined();
    expect(summarizerFromEnv({})).toBeUndefined();
  });
  it("rejects a partial configuration without echoing the key", () => {
    expect(() => llmConfigFromEnv({ KUBE_TRIAGE_LLM_API_KEY: KEY })).toThrow(/together; missing: KUBE_TRIAGE_LLM_URL, KUBE_TRIAGE_LLM_MODEL/);
    try {
      llmConfigFromEnv({ KUBE_TRIAGE_LLM_API_KEY: KEY });
    } catch (e) {
      expect((e as Error).message).not.toContain(KEY);
    }
  });
  it("requires https except on loopback, and no embedded credentials", () => {
    const base = { KUBE_TRIAGE_LLM_API_KEY: KEY, KUBE_TRIAGE_LLM_MODEL: "m" };
    expect(() => llmConfigFromEnv({ ...base, KUBE_TRIAGE_LLM_URL: "http://api.example.com/v1" })).toThrow(/https/);
    expect(() => llmConfigFromEnv({ ...base, KUBE_TRIAGE_LLM_URL: "not a url" })).toThrow(/valid URL/);
    expect(() => llmConfigFromEnv({ ...base, KUBE_TRIAGE_LLM_URL: "https://u:p@api.example.com/v1" })).toThrow(/credentials/);
    expect(llmConfigFromEnv({ ...base, KUBE_TRIAGE_LLM_URL: "https://api.example.com/v1/chat/completions" })).toMatchObject({ model: "m" });
    expect(llmConfigFromEnv({ ...base, KUBE_TRIAGE_LLM_URL: "http://localhost:8080/v1" })).toBeDefined();
  });
});

describe("LLM summarizer over HTTP", () => {
  it("sends only the redacted digest and returns validated, cited statements", async () => {
    const { url, seen } = await serve(() => ({ body: reply({ statements: [{ text: "The app ran out of memory.", evidenceIds: ["e1"] }, { text: "Made up", evidenceIds: ["nope"] }] }) }));
    const result = await summarizeTimeline(timeline, createLlmSummarizer({ url, apiKey: KEY, model: "m" }));
    expect(result).toMatchObject({ status: "ok", summary: { statements: [{ evidenceIds: ["e1"] }], dropped: 1 } });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.auth).toBe(`Bearer ${KEY}`);
    expect(seen[0]!.body).not.toContain(SECRET_IN_DATA);
    expect(seen[0]!.body).not.toContain("oom-killed"); // tags are not sent
    const sent = JSON.parse(seen[0]!.body) as { model: string; messages: { content: string }[] };
    expect(sent.model).toBe("m");
    expect(sent.messages[1]!.content).toContain("e1");
  });

  it("accepts a reply wrapped in a code fence", async () => {
    const { url } = await serve(() => ({ body: reply('```json\n{"statements":[{"text":"x","evidenceIds":["e1"]}]}\n```') }));
    expect((await summarizeTimeline(timeline, createLlmSummarizer({ url, apiKey: KEY, model: "m" }))).status).toBe("ok");
  });

  it.each([
    ["not JSON", reply("sorry, I cannot")],
    ["uncited", reply({ statements: [{ text: "x", evidenceIds: [] }] })],
    ["wrong shape", JSON.stringify({ nothing: true })],
    ["garbage body", "<html>"],
  ])("gives no summary for an invalid reply (%s)", async (_n, body) => {
    const { url } = await serve(() => ({ body }));
    expect((await summarizeTimeline(timeline, createLlmSummarizer({ url, apiKey: KEY, model: "m" }))).status).toBe("empty");
  });

  it("reports an HTTP error by status only, never the body or the key", async () => {
    const { url } = await serve(() => ({ status: 401, body: `bad key ${KEY}` }));
    const result = await summarizeTimeline(timeline, summarizerFromEnv({ KUBE_TRIAGE_LLM_URL: url, KUBE_TRIAGE_LLM_API_KEY: KEY, KUBE_TRIAGE_LLM_MODEL: "m" })!);
    expect(result).toEqual({ status: "error", message: "the AI provider returned HTTP 401" });
  });

  it("times out", async () => {
    const { url } = await serve(() => ({ delayMs: 500, body: reply({ statements: [] }) }));
    const result = await summarizeTimeline(timeline, createLlmSummarizer({ url, apiKey: KEY, model: "m", timeoutMs: 50 }));
    expect(result).toEqual({ status: "error", message: "the AI provider timed out" });
  });

  it("refuses an oversized response", async () => {
    const { url } = await serve(() => ({ body: reply("x".repeat(300 * 1024)) }));
    const result = await summarizeTimeline(timeline, createLlmSummarizer({ url, apiKey: KEY, model: "m" }));
    expect(result).toEqual({ status: "error", message: "response too large" });
  });

  it("does not follow redirects, so the key is not forwarded", async () => {
    const other = await serve(() => ({ body: reply({ statements: [] }) }));
    const first = await serve(() => ({ status: 307, headers: { location: other.url } }));
    const result = await summarizeTimeline(timeline, createLlmSummarizer({ url: first.url, apiKey: KEY, model: "m" }));
    expect(result.status).toBe("error");
    expect(other.seen).toHaveLength(0);
  });

  it("makes no request when disabled", async () => {
    const { seen } = await serve(() => ({ body: reply({ statements: [] }) }));
    expect(await summarizeTimeline(timeline, summarizerFromEnv({}))).toEqual({ status: "disabled" });
    expect(seen).toHaveLength(0);
  });
});

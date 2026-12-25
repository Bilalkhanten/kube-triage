import { describe, expect, it } from "vitest";
import { EvidenceSchema, type Connector } from "@kube-triage/core";
import { SourcesUnreadableError, createProgram, renderTimeline, type ProgramDeps } from "../src/index.js";

const NOW = new Date("2026-01-01T11:00:00Z");

const fake: Connector = {
  name: "kubernetes",
  collect: async () => [
    EvidenceSchema.parse({
      id: "k1",
      source: "kubernetes",
      kind: "k8s.pod.container-terminated",
      observedAt: "2026-01-01T10:20:00Z",
      severity: "critical",
      summary: "Container app in checkout-abc was OOMKilled (exit code 137)",
      subject: { kind: "Pod", name: "checkout-abc", namespace: "shop" },
      tags: ["oom-killed"],
    }),
  ],
};

function run(args: string[], overrides: Partial<ProgramDeps> = {}) {
  let out = "";
  let seen: { prometheusUrl: string | undefined; kubernetes: boolean } | undefined;
  const program = createProgram({
    buildConnectors: (options) => {
      seen = { prometheusUrl: options.prometheusUrl, kubernetes: options.kubernetes };
      return [fake];
    },
    now: () => NOW,
    write: (t) => (out += t),
    writeErr: () => {},
    env: {},
    isTTY: false,
    ...overrides,
  });
  return { program, output: () => out, seen: () => seen, parse: () => program.parseAsync(["node", "kube-triage", ...args]) };
}

describe("kube-triage investigate", () => {
  it("prints a timeline with likely causes that cite the evidence", async () => {
    const r = run(["investigate", "-n", "shop", "-s", "checkout", "--since", "1h"]);
    await r.parse();
    const text = r.output();
    expect(text).toContain("Investigation of shop/checkout");
    expect(text).toContain("10:20:00  CRIT");
    expect(text).toContain("OOMKilled");
    expect(text).toContain("Likely causes");
    expect(text).toContain("Container is running out of memory");
    expect(text).toContain("evidence: [1]");
    expect(text).not.toContain("\u001b["); // not a TTY: no colors
  });

  it("emits valid JSON with --json", async () => {
    const r = run(["investigate", "-n", "shop", "--json"]);
    await r.parse();
    const parsed = JSON.parse(r.output());
    expect(parsed.scope).toMatchObject({ namespace: "shop", from: "2026-01-01T10:30:00.000Z", to: "2026-01-01T11:00:00.000Z" });
    expect(parsed.entries).toHaveLength(1);
  });

  it("reads the Prometheus URL from the environment", async () => {
    const r = run(["investigate", "-n", "shop"], { env: { PROMETHEUS_URL: "http://prom:9090" } });
    await r.parse();
    expect(r.seen()?.prometheusUrl).toBe("http://prom:9090");
  });

  it("reads the Loki URL from the environment and from --loki-url", async () => {
    let seen: string | undefined;
    const build = (o: { lokiUrl?: string }) => {
      seen = o.lokiUrl;
      return [fake];
    };
    await run(["investigate", "-n", "shop"], { env: { LOKI_URL: "http://loki:3100" }, buildConnectors: build }).parse();
    expect(seen).toBe("http://loki:3100");
    await run(["investigate", "-n", "shop", "--loki-url", "http://other:3100"], { env: { LOKI_URL: "http://loki:3100" }, buildConnectors: build }).parse();
    expect(seen).toBe("http://other:3100");
  });

  it("points at matching runbooks, in text and in JSON", async () => {
    const dir = new URL("../../../runbooks", import.meta.url).pathname;
    const text = run(["investigate", "-n", "shop", "--runbooks", dir]);
    await text.parse();
    expect(text.output()).toContain("runbook: Container is running out of memory (oom-killed.md)");

    const json = run(["investigate", "-n", "shop", "--runbooks", dir, "--json"]);
    await json.parse();
    expect(JSON.parse(json.output()).runbooks).toEqual([
      { hypothesisId: "oom-killed", id: "oom-killed", title: "Container is running out of memory" },
    ]);

    const none = run(["investigate", "-n", "shop", "--json"]);
    await none.parse();
    expect(JSON.parse(none.output()).runbooks).toBeUndefined();
  });

  it("fails clearly when the runbooks directory does not exist", async () => {
    await expect(run(["investigate", "-n", "shop", "--runbooks", "/nonexistent-dir"]).parse()).rejects.toThrow(/ENOENT/);
  });

  it("requires a namespace and a valid duration", async () => {
    await expect(run(["investigate"]).parse()).rejects.toThrow(/namespace/);
    await expect(run(["investigate", "-n", "shop", "--since", "soon"]).parse()).rejects.toThrow(/Invalid duration/);
  });

  it("refuses to run with no data source", async () => {
    const r = run(["investigate", "-n", "shop", "--no-kubernetes"], { buildConnectors: () => [] });
    await expect(r.parse()).rejects.toThrow(/No data source is configured.*--kubeconfig.*--prometheus-url/s);
  });

  describe("when sources fail", () => {
    const broken = (name: string): Connector => ({
      name,
      collect: async () => {
        throw new Error(`${name} is unreachable`);
      },
    });

    it("exits with an error, after printing the report, when EVERY source failed", async () => {
      const r = run(["investigate", "-n", "shop"], { buildConnectors: () => [broken("kubernetes"), broken("prometheus")] });
      await expect(r.parse()).rejects.toBeInstanceOf(SourcesUnreadableError);
      expect(r.output()).toContain("kubernetes: kubernetes is unreachable");
      expect(r.output()).toContain("does not mean nothing is wrong");
      expect(r.output()).not.toContain("No evidence of a problem");
    });

    it("also fails with --json, still printing the JSON", async () => {
      const r = run(["investigate", "-n", "shop", "--json"], { buildConnectors: () => [broken("kubernetes")] });
      await expect(r.parse()).rejects.toMatchObject({ exitCode: 2 });
      expect(JSON.parse(r.output()).errors).toHaveLength(1);
    });

    it("succeeds when at least one source could be read, and still lists the failed one", async () => {
      const r = run(["investigate", "-n", "shop"], { buildConnectors: () => [fake, broken("prometheus")] });
      await expect(r.parse()).resolves.toBeDefined();
      expect(r.output()).toContain("prometheus: prometheus is unreachable");
      expect(r.output()).toContain("OOMKilled");
    });

    it("succeeds quietly when sources are readable and simply have nothing to report", async () => {
      const empty: Connector = { name: "kubernetes", collect: async () => [] };
      const r = run(["investigate", "-n", "shop"], { buildConnectors: () => [empty] });
      await expect(r.parse()).resolves.toBeDefined();
      expect(r.output()).toContain("No evidence of a problem was found in this window.");
    });
  });

  it("rejects namespaces that are not valid Kubernetes names", async () => {
    await expect(run(["investigate", "-n", 'x"} or vector(1) #']).parse()).rejects.toThrow();
  });
});

describe("renderTimeline workloads", () => {
  it("lists affected workloads with their pods and evidence numbers, and skips info-only ones", () => {
    const e = (id: string, severity: "info" | "critical", name: string, workload: { kind: string; name: string }) =>
      EvidenceSchema.parse({ id, source: "kubernetes", kind: "k8s.pod.condition", observedAt: "2026-01-01T10:20:00Z", severity, summary: id, subject: { kind: "Pod", name }, workload });
    const text = renderTimeline(
      {
        scope: { namespace: "shop", from: "2026-01-01T10:00:00Z", to: "2026-01-01T11:00:00Z" },
        generatedAt: NOW.toISOString(),
        entries: [e("a", "critical", "checkout-1", { kind: "Deployment", name: "checkout" }), e("b", "info", "quiet-1", { kind: "Deployment", name: "quiet" })],
        hypotheses: [],
        errors: [],
      },
      { color: false },
    );
    expect(text).toContain("Affected workloads");
    expect(text).toContain("CRIT  Deployment/checkout, 1 pod: checkout-1  evidence: [1]");
    expect(text).not.toContain("Deployment/quiet");
  });
});

describe("renderTimeline", () => {
  const scope = { namespace: "shop", from: "2026-01-01T10:00:00Z", to: "2026-01-01T11:00:00Z" };

  it("says nothing was found only when every source could be read", () => {
    const text = renderTimeline({ scope, generatedAt: NOW.toISOString(), entries: [], hypotheses: [], errors: [] }, { color: false });
    expect(text).toContain("No evidence of a problem was found in this window.");
    expect(text).not.toContain("could not be read");
  });

  it("does not claim all is well when a source could not be read, and lists the failure", () => {
    const text = renderTimeline(
      { scope, generatedAt: NOW.toISOString(), entries: [], hypotheses: [], errors: [{ source: "prometheus", message: "connection refused" }] },
      { color: false },
    );
    expect(text).not.toContain("No evidence of a problem");
    expect(text).toContain("this does not mean nothing is wrong");
    expect(text).toContain("could not be read");
    expect(text).toContain("prometheus: connection refused");
  });
});

describe("AI summary", () => {
  const summarizer = {
    summarize: async () => ({ statements: [{ text: "The checkout container ran out of memory.", evidenceIds: ["k1"] }] }),
  };

  it("is absent unless a summarizer is configured", async () => {
    const r = run(["investigate", "-n", "shop", "--json"]);
    await r.parse();
    const parsed = JSON.parse(r.output());
    expect(parsed.aiSummary).toBeUndefined();
    expect(parsed.aiSummaryError).toBeUndefined();
    const t = run(["investigate", "-n", "shop"]);
    await t.parse();
    expect(t.output()).not.toContain("AI summary");
  });

  it("shows a labelled block that cites evidence numbers", async () => {
    const r = run(["investigate", "-n", "shop"], { summarizer });
    await r.parse();
    expect(r.output()).toContain("AI summary (unverified)");
    expect(r.output()).toContain("ran out of memory. [1]");
    expect(r.output()).toContain("Likely causes"); // the deterministic result is still there
  });

  it("adds it to --json as unverified", async () => {
    const r = run(["investigate", "-n", "shop", "--json"], { summarizer });
    await r.parse();
    expect(JSON.parse(r.output()).aiSummary).toMatchObject({ unverified: true, statements: [{ evidenceIds: ["k1"] }] });
  });

  it("leaves the timeline unchanged when the provider fails", async () => {
    const failing = { summarize: async () => { throw new Error("boom token=abc123def456"); } };
    const plain = run(["investigate", "-n", "shop", "--json"]);
    await plain.parse();
    const r = run(["investigate", "-n", "shop", "--json"], { summarizer: failing });
    await r.parse();
    const { aiSummaryError, ...rest } = JSON.parse(r.output());
    expect(rest).toEqual(JSON.parse(plain.output()));
    expect(aiSummaryError).toContain("boom");
    expect(aiSummaryError).not.toContain("abc123def456");
  });

  it("rejects a half-configured provider before collecting anything", async () => {
    let collected = false;
    const r = run(["investigate", "-n", "shop"], {
      env: { KUBE_TRIAGE_LLM_API_KEY: "k-123456789" },
      buildConnectors: () => [{ name: "x", collect: async () => { collected = true; return []; } }],
    });
    await expect(r.parse()).rejects.toThrow(/together/);
    expect(collected).toBe(false);
  });
});


describe("evidence gaps", () => {
  const gappy: Connector = {
    name: "kubernetes",
    collect: async (_scope, options) => {
      options?.reportGap?.({ kind: "failed", message: "Could not list PersistentVolumeClaims: HTTP 500" });
      options?.reportGap?.({ kind: "limitation", message: "Node pressure was not checked." });
      return [];
    },
  };

  it("lists failed checks and limitations separately and does not claim all is well", async () => {
    const r = run(["investigate", "-n", "shop"], { buildConnectors: () => [gappy] });
    await expect(r.parse()).resolves.toBeDefined(); // the source answered, so this is not exit code 2
    const text = r.output();
    expect(text).toContain("Some checks could not run, so evidence may be missing:\n  kubernetes: Could not list PersistentVolumeClaims: HTTP 500");
    expect(text).toContain("Limitations of this run:\n  kubernetes: Node pressure was not checked.");
    expect(text).toContain("does not mean nothing is wrong");
  });

  it("includes them in --json", async () => {
    const r = run(["investigate", "-n", "shop", "--json"], { buildConnectors: () => [gappy] });
    await r.parse();
    expect(JSON.parse(r.output()).gaps.map((g: { kind: string }) => g.kind)).toEqual(["failed", "limitation"]);
  });
});

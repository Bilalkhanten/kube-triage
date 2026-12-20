import { describe, expect, it, vi } from "vitest";
import {
  SUMMARY_LIMITS,
  buildSummaryInput,
  summarizeTimeline,
  validateSummary,
  type Evidence,
  type Summarizer,
  type SummaryInput,
  type Timeline,
} from "../src/index.js";

function ev(id: string, over: Partial<Evidence> = {}): Evidence {
  return {
    id,
    source: "kubernetes",
    kind: "k8s.pod.container-state",
    observedAt: "2026-01-01T00:00:00Z",
    severity: "warning",
    summary: `summary ${id}`,
    subject: { kind: "Pod", name: `pod-${id}`, namespace: "shop" },
    tags: [],
    data: {},
    ...over,
  };
}

function timeline(entries: Evidence[]): Timeline {
  return {
    scope: { namespace: "shop", from: "2026-01-01T00:00:00Z", to: "2026-01-01T01:00:00Z" },
    generatedAt: "2026-01-01T01:00:00Z",
    entries,
    hypotheses: entries.length
      ? [{ id: "oom", title: "Out of memory", confidence: "high", rationale: "r", evidenceIds: [entries[0]!.id], suggestedChecks: [] }]
      : [],
    errors: [],
  };
}

describe("buildSummaryInput", () => {
  it("never includes raw data or tags, and redacts secrets", () => {
    const e = ev("a", {
      summary: "login failed password=hunter2hunter2",
      data: { env: "TOKEN=abc" },
      tags: ["secret-tag"],
    });
    const json = JSON.stringify(buildSummaryInput(timeline([e])));
    expect(json).not.toContain("hunter2");
    expect(json).not.toContain("TOKEN=abc");
    expect(json).not.toContain("secret-tag");
  });

  it("caps entries (most severe first) and entry length", () => {
    const many = Array.from({ length: SUMMARY_LIMITS.maxDigestEntries + 10 }, (_, i) =>
      ev(`i${i}`, { severity: "info", summary: "x".repeat(1000) }),
    );
    many.push(ev("crit", { severity: "critical" }));
    const input = buildSummaryInput(timeline(many));
    expect(input.entries).toHaveLength(SUMMARY_LIMITS.maxDigestEntries);
    expect(input.entries[0]!.id).toBe("crit");
    expect(input.entries[1]!.summary.length).toBeLessThanOrEqual(SUMMARY_LIMITS.maxEntryChars + 1);
  });

  it("drops hypothesis evidence ids that were cut from the digest", () => {
    const t = timeline([ev("a", { severity: "info" })]);
    const filler = Array.from({ length: SUMMARY_LIMITS.maxDigestEntries }, (_, i) => ev(`c${i}`, { severity: "critical" }));
    t.entries.push(...filler);
    expect(buildSummaryInput(t).hypotheses[0]!.evidenceIds).toEqual([]);
  });
});

describe("validateSummary", () => {
  const input: SummaryInput = buildSummaryInput(timeline([ev("a"), ev("b")]));

  it("keeps statements that cite known evidence and dedupes ids", () => {
    const out = validateSummary({ statements: [{ text: "Pod a restarted.", evidenceIds: ["a", "a", "b"] }] }, input);
    expect(out?.statements).toEqual([{ text: "Pod a restarted.", evidenceIds: ["a", "b"] }]);
    expect(out?.dropped).toBe(0);
  });

  it("drops statements with no citation, an unknown citation, or a bad shape", () => {
    const out = validateSummary(
      {
        statements: [
          { text: "ok", evidenceIds: ["a"] },
          { text: "uncited", evidenceIds: [] },
          { text: "invented", evidenceIds: ["zzz"] },
          { text: "partly invented", evidenceIds: ["a", "zzz"] },
          "not an object",
        ],
      },
      input,
    );
    expect(out?.statements.map((s) => s.text)).toEqual(["ok"]);
    expect(out?.dropped).toBe(4);
  });

  it("returns undefined when nothing valid remains or the shape is wrong", () => {
    expect(validateSummary({ statements: [{ text: "x", evidenceIds: ["zzz"] }] }, input)).toBeUndefined();
    expect(validateSummary("free text", input)).toBeUndefined();
    expect(validateSummary(null, input)).toBeUndefined();
  });

  it("redacts and caps statement text and limits the count", () => {
    const statements = Array.from({ length: SUMMARY_LIMITS.maxStatements + 3 }, () => ({
      text: `leaked password=hunter2hunter2 ${"y".repeat(2000)}`,
      evidenceIds: ["a"],
    }));
    const out = validateSummary({ statements }, input)!;
    expect(out.statements).toHaveLength(SUMMARY_LIMITS.maxStatements);
    expect(out.dropped).toBe(3);
    expect(out.statements[0]!.text).not.toContain("hunter2");
    expect(out.statements[0]!.text.length).toBeLessThanOrEqual(SUMMARY_LIMITS.maxStatementChars + 1);
  });
});

describe("summarizeTimeline", () => {
  it("is off by default: no summarizer means nothing is built or sent", async () => {
    expect(await summarizeTimeline(timeline([ev("a")]))).toEqual({ status: "disabled" });
  });

  it("does not call the summarizer for an empty timeline", async () => {
    const summarize = vi.fn();
    expect(await summarizeTimeline(timeline([]), { summarize })).toEqual({ status: "empty" });
    expect(summarize).not.toHaveBeenCalled();
  });

  it("passes only the digest and returns a validated summary", async () => {
    const seen: SummaryInput[] = [];
    const s: Summarizer = {
      summarize: async (input) => {
        seen.push(input);
        return { statements: [{ text: "Pod restarted.", evidenceIds: ["a"] }] };
      },
    };
    const result = await summarizeTimeline(timeline([ev("a", { data: { secret: "x" } })]), s);
    expect(result.status).toBe("ok");
    expect(JSON.stringify(seen[0])).not.toContain('"data"');
  });

  it("reports a throwing summarizer as a redacted error, without throwing", async () => {
    const s: Summarizer = {
      summarize: async () => {
        throw new Error("401 Authorization: Bearer abcdefghijklmnop");
      },
    };
    const result = await summarizeTimeline(timeline([ev("a")]), s);
    expect(result.status).toBe("error");
    expect(JSON.stringify(result)).not.toContain("abcdefghijklmnop");
  });

  it("reports empty when the summarizer returns only invalid output", async () => {
    const s: Summarizer = { summarize: async () => ({ statements: [{ text: "x", evidenceIds: ["nope"] }] }) };
    expect(await summarizeTimeline(timeline([ev("a")]), s)).toEqual({ status: "empty" });
  });
});

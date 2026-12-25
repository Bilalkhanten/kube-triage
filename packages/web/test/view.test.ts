import { describe, expect, it } from "vitest";
import { buildTimeline, type EvidenceInput } from "@kube-triage/core";
import { aiSummaryView, clock, dateTime, gapView, hypothesisCards, timelineRows, workloadRows } from "../src/lib/view.js";

const scope = { namespace: "shop", from: "2026-01-01T10:00:00Z", to: "2026-01-01T11:00:00Z" };
const ev = (id: string, at: string, tags: string[] = [], severity: EvidenceInput["severity"] = "warning"): EvidenceInput => ({
  id,
  source: "kubernetes",
  kind: "k8s.test",
  observedAt: at,
  severity,
  summary: `summary of ${id}`,
  subject: { kind: "Pod", name: "p" },
  tags,
});

describe("view model", () => {
  const timeline = buildTimeline({
    scope,
    evidence: [ev("late", "2026-01-01T10:40:00Z"), ev("oom", "2026-01-01T10:20:00Z", ["oom-killed"], "critical"), ev("probe", "2026-01-01T10:30:00Z", ["probe-failure"])],
  });

  it("numbers rows in timeline order and records which causes cite them", () => {
    const rows = timelineRows(timeline);
    expect(rows.map((r) => [r.number, r.id])).toEqual([
      [1, "oom"],
      [2, "probe"],
      [3, "late"],
    ]);
    const causeFor = (id: string) => rows.find((r) => r.id === id)?.citedBy;
    expect(causeFor("oom")?.length).toBe(1);
    expect(causeFor("late")).toEqual([]);
  });

  it("turns each cause's evidence ids into row numbers", () => {
    const cards = hypothesisCards(timeline);
    const oom = cards.find((c) => c.id === "oom-killed");
    expect(oom?.cites).toEqual([1]);
    expect(cards.find((c) => c.id === "probe-failure")?.cites).toEqual([2]);
    expect(cards.map((c) => c.number)).toEqual(cards.map((_, i) => i + 1));
  });

  it("attaches each runbook to the cause it belongs to", () => {
    const refs = [
      { hypothesisId: "oom-killed", id: "oom-killed", title: "Container is running out of memory" },
      { hypothesisId: "nothing-here", id: "other", title: "Unrelated" },
    ];
    const cards = hypothesisCards(timeline, refs);
    expect(cards.find((c) => c.id === "oom-killed")?.runbooks).toEqual([{ id: "oom-killed", title: "Container is running out of memory" }]);
    expect(cards.find((c) => c.id === "probe-failure")?.runbooks).toEqual([]);
    expect(hypothesisCards(timeline).every((c) => c.runbooks.length === 0)).toBe(true);
  });

  it("ignores citations of evidence that is not in the timeline", () => {
    const broken = { ...timeline, hypotheses: [{ ...timeline.hypotheses[0]!, evidenceIds: ["missing", "oom"] }] };
    expect(hypothesisCards(broken)[0]?.cites).toEqual([1]);
  });

  it("formats times in UTC regardless of the machine's timezone", () => {
    expect(clock("2026-01-01T10:20:05+02:00")).toBe("08:20:05");
    expect(dateTime("2026-01-01T23:59:59Z")).toBe("2026-01-01 23:59 UTC");
  });
});

describe("aiSummaryView", () => {
  const t = buildTimeline({ scope, evidence: [ev("a", "2026-01-01T10:10:00Z"), ev("b", "2026-01-01T10:20:00Z")] });

  it("labels the summary as unverified and cites timeline rows", () => {
    const view = aiSummaryView(t, { unverified: true, statements: [{ text: "Memory ran out.", evidenceIds: ["b", "missing"] }] });
    expect(view?.label).toBe("AI summary (unverified)");
    expect(view?.note).toContain("language model");
    expect(view?.statements).toEqual([{ text: "Memory ran out.", cites: [2] }]);
  });

  it("is absent when there is no summary", () => {
    expect(aiSummaryView(t)).toBeNull();
  });
});

describe("workloadRows", () => {
  it("groups failing pods under their workload and cites timeline rows", () => {
    const owned = (id: string, at: string, pod: string, severity: EvidenceInput["severity"]): EvidenceInput => ({
      ...ev(id, at, [], severity),
      subject: { kind: "Pod", name: pod },
      workload: { kind: "Deployment", name: "checkout" },
    });
    const t = buildTimeline({
      scope,
      evidence: [owned("a", "2026-01-01T10:10:00Z", "checkout-1", "warning"), owned("b", "2026-01-01T10:20:00Z", "checkout-2", "critical"), ev("x", "2026-01-01T10:30:00Z")],
    });
    expect(workloadRows(t)).toEqual([{ label: "Deployment/checkout", tone: "critical", pods: ["checkout-1", "checkout-2"], cites: [1, 2] }]);
  });

  it("is empty when nothing has an owner", () => {
    expect(workloadRows(buildTimeline({ scope, evidence: [ev("x", "2026-01-01T10:30:00Z")] }))).toEqual([]);
  });
});

describe("gapView", () => {
  it("separates failed checks from limitations, and is empty for timelines without gaps", () => {
    expect(gapView(buildTimeline({ scope, evidence: [] }))).toEqual({ failed: [], limitations: [] });
    const gaps = [
      { source: "kubernetes", kind: "failed" as const, message: "claims" },
      { source: "kubernetes", kind: "limitation" as const, message: "nodes" },
    ];
    expect(gapView(buildTimeline({ scope, evidence: [], gaps }))).toEqual({ failed: ["kubernetes: claims"], limitations: ["kubernetes: nodes"] });
  });
});

import { z } from "zod";
import { redactSecrets } from "./redact.js";
import type { Evidence, Timeline } from "./schemas.js";

/** Limits that keep what leaves the process, and what comes back, small and bounded. */
export const SUMMARY_LIMITS = {
  /** Most evidence items put in the digest, most severe first. */
  maxDigestEntries: 50,
  /** Longest evidence summary placed in the digest. */
  maxEntryChars: 300,
  /** Most statements kept from a summarizer. */
  maxStatements: 8,
  /** Longest statement kept. */
  maxStatementChars: 500,
} as const;

/** One item of the only input a summarizer ever receives. `data` and tags are never included. */
export interface DigestEntry {
  id: string;
  source: string;
  kind: string;
  severity: Evidence["severity"];
  summary: string;
  subject: string;
  workload?: string;
}

export interface SummaryInput {
  scope: { namespace: string; service?: string; from: string; to: string };
  entries: DigestEntry[];
  /** Hypotheses as already derived by rules; the summarizer explains, it does not diagnose. */
  hypotheses: { id: string; title: string; confidence: string; evidenceIds: string[] }[];
}

/**
 * The seam for an optional LLM. Implementations only see a `SummaryInput` (already redacted and
 * capped) and must return statements that cite evidence ids from it. Off by default: with no
 * summarizer nothing is built and nothing leaves the process.
 */
export interface Summarizer {
  summarize(input: SummaryInput): Promise<unknown>;
}

export const SummaryStatementSchema = z.object({
  text: z.string().min(1),
  evidenceIds: z.array(z.string().min(1)).min(1),
});
const SummaryOutputSchema = z.object({ statements: z.array(z.unknown()) });

/** A summary as it is stored and served: always marked as unverified model output. */
export const AiSummarySchema = z.object({
  unverified: z.literal(true),
  statements: z.array(SummaryStatementSchema).min(1),
});
export type AiSummary = z.infer<typeof AiSummarySchema>;

export interface Summary {
  statements: { text: string; evidenceIds: string[] }[];
  /** Statements dropped because they were malformed or cited evidence that does not exist. */
  dropped: number;
}

const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 } as const;

function cap(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Builds the redacted, capped digest. Raw `data` never goes in. */
export function buildSummaryInput(timeline: Timeline): SummaryInput {
  const sorted = [...timeline.entries].sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
  );
  const entries = sorted.slice(0, SUMMARY_LIMITS.maxDigestEntries).map((e): DigestEntry => {
    const entry: DigestEntry = {
      id: e.id,
      source: e.source,
      kind: e.kind,
      severity: e.severity,
      summary: cap(redactSecrets(e.summary), SUMMARY_LIMITS.maxEntryChars),
      subject: redactSecrets(`${e.subject.kind}/${e.subject.name}`),
    };
    if (e.workload) entry.workload = redactSecrets(`${e.workload.kind}/${e.workload.name}`);
    return entry;
  });
  const included = new Set(entries.map((e) => e.id));
  return {
    scope: {
      namespace: timeline.scope.namespace,
      ...(timeline.scope.service ? { service: timeline.scope.service } : {}),
      from: timeline.scope.from,
      to: timeline.scope.to,
    },
    entries,
    hypotheses: timeline.hypotheses.map((h) => ({
      id: h.id,
      title: redactSecrets(h.title),
      confidence: h.confidence,
      evidenceIds: h.evidenceIds.filter((id) => included.has(id)),
    })),
  };
}

/**
 * Checks what a summarizer returned. A statement is kept only if it is well formed and every id it
 * cites was in the digest sent; text is redacted and capped. Never throws.
 */
export function validateSummary(raw: unknown, input: SummaryInput): Summary | undefined {
  const parsed = SummaryOutputSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const known = new Set(input.entries.map((e) => e.id));
  const statements: Summary["statements"] = [];
  let dropped = 0;
  for (const item of parsed.data.statements) {
    const s = SummaryStatementSchema.safeParse(item);
    if (!s.success || !s.data.evidenceIds.every((id) => known.has(id))) {
      dropped += 1;
      continue;
    }
    if (statements.length >= SUMMARY_LIMITS.maxStatements) {
      dropped += 1;
      continue;
    }
    statements.push({
      text: cap(redactSecrets(s.data.text), SUMMARY_LIMITS.maxStatementChars),
      evidenceIds: [...new Set(s.data.evidenceIds)],
    });
  }
  return statements.length > 0 ? { statements, dropped } : undefined;
}

export type SummarizeResult =
  | { status: "disabled" }
  | { status: "empty" }
  | { status: "error"; message: string }
  | { status: "ok"; summary: Summary };

/**
 * Optionally summarises a timeline. Returns `disabled` when no summarizer is given, `empty` when
 * there is nothing to summarise or nothing valid came back, and `error` (redacted message) when the
 * summarizer throws. The deterministic timeline and hypotheses are never changed.
 */
export async function summarizeTimeline(timeline: Timeline, summarizer?: Summarizer): Promise<SummarizeResult> {
  if (!summarizer) return { status: "disabled" };
  if (timeline.entries.length === 0) return { status: "empty" };
  const input = buildSummaryInput(timeline);
  try {
    const summary = validateSummary(await summarizer.summarize(input), input);
    return summary ? { status: "ok", summary } : { status: "empty" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { status: "error", message: cap(redactSecrets(message), 200) };
  }
}

import { z } from "zod";
import { matchRunbooks, type Runbook } from "./runbooks.js";
import type { Hypothesis, Timeline } from "./schemas.js";

/** A pointer from a likely cause to a runbook, small enough to ship in every response. */
export const RunbookRefSchema = z.object({
  hypothesisId: z.string(),
  id: z.string(),
  title: z.string(),
});
export type RunbookRef = z.infer<typeof RunbookRefSchema>;

/**
 * Which runbooks apply to which likely causes, as plain references. The CLI, the MCP server,
 * the API and the dashboard all use this one shape. Runbook bodies are never sent, only ids
 * and titles; the Markdown stays in the repository where people read it.
 */
export function runbookRefs(hypotheses: Hypothesis[], runbooks: Runbook[]): RunbookRef[] {
  return [...matchRunbooks(hypotheses, runbooks)].flatMap(([hypothesisId, list]) => list.map((r) => ({ hypothesisId, id: r.id, title: r.title })));
}

/**
 * True when part of what should have been looked at was not, so finding nothing proves nothing.
 * Expected limitations of a deployment do not count.
 */
export function isIncomplete(timeline: Pick<Timeline, "errors" | "gaps">): boolean {
  return timeline.errors.length > 0 || (timeline.gaps ?? []).some((g) => g.kind === "failed");
}

/**
 * What to say when the timeline has no evidence. "No evidence of a problem" is only true when every
 * source could be read; if some could not, an empty timeline says nothing about the system.
 */
export function emptyTimelineMessage(timeline: Pick<Timeline, "errors" | "gaps">): string {
  if (timeline.errors.length > 0) return "No evidence was found, but some sources could not be read (see below), so this does not mean nothing is wrong.";
  if (isIncomplete(timeline)) return "No evidence was found, but some checks could not run (see below), so this does not mean nothing is wrong.";
  if (timeline.gaps?.length) return "No evidence of a problem was found in what could be checked (see below).";
  return "No evidence of a problem was found in this window.";
}

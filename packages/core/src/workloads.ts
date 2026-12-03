import type { Evidence, Severity } from "./schemas.js";

export interface WorkloadGroup {
  kind: string;
  name: string;
  /** Ids of evidence owned by this workload, in the order given. */
  evidenceIds: string[];
  /** Distinct pods that contributed evidence. */
  pods: string[];
  worst: Severity;
}

const RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };

/**
 * Groups evidence by owning workload. Evidence with no resolved workload is left out. Groups with
 * the worst severity come first, then by name, so the output is stable.
 */
export function groupByWorkload(entries: Evidence[]): WorkloadGroup[] {
  const groups = new Map<string, WorkloadGroup>();
  for (const e of entries) {
    if (!e.workload) continue;
    const key = `${e.workload.kind}/${e.workload.name}`;
    let g = groups.get(key);
    if (!g) {
      g = { kind: e.workload.kind, name: e.workload.name, evidenceIds: [], pods: [], worst: "info" };
      groups.set(key, g);
    }
    g.evidenceIds.push(e.id);
    if (e.subject.kind === "Pod" && !g.pods.includes(e.subject.name)) g.pods.push(e.subject.name);
    if (RANK[e.severity] > RANK[g.worst]) g.worst = e.severity;
  }
  return [...groups.values()].sort((a, b) => RANK[b.worst] - RANK[a.worst] || `${a.kind}/${a.name}`.localeCompare(`${b.kind}/${b.name}`));
}

/** Workloads with something wrong: a healthy owner of one noisy info event is not worth a line. */
export function affectedWorkloads(entries: Evidence[]): WorkloadGroup[] {
  return groupByWorkload(entries).filter((g) => g.worst !== "info");
}

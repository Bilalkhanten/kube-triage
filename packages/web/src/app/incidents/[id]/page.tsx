import Link from "next/link";
import { notFound } from "next/navigation";
import { emptyTimelineMessage } from "@kube-triage/core";
import { Badge } from "../../../components/badge";
import { getIncident } from "../../../lib/api";
import { aiSummaryView, CONFIDENCE_CLASSES, dateTime, gapView, hypothesisCards, timelineRows, TONE_CLASSES, TONE_LABEL, workloadRows } from "../../../lib/view";

export const dynamic = "force-dynamic";

export default async function IncidentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const incident = await getIncident(id);
  if (!incident) notFound();

  const rows = timelineRows(incident.timeline);
  const causes = hypothesisCards(incident.timeline, incident.runbooks);
  const workloads = workloadRows(incident.timeline);
  const ai = aiSummaryView(incident.timeline, incident.aiSummary);
  const gaps = gapView(incident.timeline);
  const target = incident.service ? `${incident.namespace}/${incident.service}` : incident.namespace;

  return (
    <>
      <p className="text-sm">
        <Link href="/" className="underline-offset-2 hover:underline">
          ← All incidents
        </Link>
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Badge className={TONE_CLASSES[incident.severity]}>{TONE_LABEL[incident.severity]}</Badge>
        <h1 className="text-2xl font-semibold tracking-tight">{incident.title}</h1>
      </div>
      <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
        <span className="font-mono">{target}</span> · {dateTime(incident.windowFrom)} to {dateTime(incident.windowTo)} · <span className="capitalize">{incident.status}</span>
      </p>

      {incident.timeline.errors.length > 0 && (
        <div role="alert" className="mt-6 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          <p className="font-medium">Some sources could not be read, so this picture is incomplete.</p>
          <ul className="mt-1 list-disc pl-5">
            {incident.timeline.errors.map((e) => (
              <li key={e.source}>
                <span className="font-mono">{e.source}</span>: {e.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {gaps.failed.length > 0 && (
        <div role="alert" className="mt-6 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          <p className="font-medium">Some checks could not run, so evidence may be missing.</p>
          <ul className="mt-1 list-disc pl-5">
            {gaps.failed.map((g, i) => (
              <li key={i} className="break-words">{g}</li>
            ))}
          </ul>
        </div>
      )}

      {gaps.limitations.length > 0 && (
        <div className="mt-6 text-sm text-slate-600 dark:text-slate-400">
          <p className="font-medium">Limitations of this investigation</p>
          <ul className="mt-1 list-disc pl-5">
            {gaps.limitations.map((g, i) => (
              <li key={i} className="break-words">{g}</li>
            ))}
          </ul>
        </div>
      )}

      <section className="mt-10" aria-labelledby="causes">
        <h2 id="causes" className="text-lg font-semibold">Likely causes</h2>
        {causes.length === 0 ? (
          <p className="mt-2 text-slate-600 dark:text-slate-400">The evidence does not match any known pattern.</p>
        ) : (
          <ol className="mt-4 space-y-4">
            {causes.map((c) => (
              <li key={c.id} className="rounded-md border border-slate-200 p-4 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">
                    {c.number}. {c.title}
                  </span>
                  <Badge className={CONFIDENCE_CLASSES[c.confidence]}>{c.confidence} confidence</Badge>
                </div>
                <p className="mt-1 text-sm">{c.rationale}</p>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">Based on evidence {c.cites.map((n) => `[${n}]`).join(" ")}</p>
                <ul className="mt-2 list-disc pl-5 text-sm">
                  {c.checks.map((check) => (
                    <li key={check}>{check}</li>
                  ))}
                </ul>
                {c.runbooks.length > 0 && (
                  <p className="mt-2 text-sm">
                    <span className="text-slate-600 dark:text-slate-400">Runbook: </span>
                    {c.runbooks.map((r) => (
                      <span key={r.id} className="mr-3">
                        {r.title} <span className="font-mono text-xs text-slate-500">({r.id}.md)</span>
                      </span>
                    ))}
                  </p>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>

      {ai && (
        <section className="mt-10 rounded-md border border-dashed border-slate-300 p-4 dark:border-slate-700" aria-labelledby="ai-summary">
          <h2 id="ai-summary" className="text-lg font-semibold">{ai.label}</h2>
          <p className="mt-1 text-xs text-slate-500">{ai.note}</p>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
            {ai.statements.map((s, i) => (
              <li key={i} className="break-words">
                {s.text} <span className="text-slate-600 dark:text-slate-400">{s.cites.map((n) => `[${n}]`).join(" ")}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {workloads.length > 0 && (
        <section className="mt-10" aria-labelledby="workloads">
          <h2 id="workloads" className="text-lg font-semibold">Affected workloads</h2>
          <ul className="mt-4 space-y-2">
            {workloads.map((w) => (
              <li key={w.label} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
                <Badge className={TONE_CLASSES[w.tone]}>{TONE_LABEL[w.tone]}</Badge>
                <span className="font-mono">{w.label}</span>
                {w.pods.length > 0 && <span className="min-w-0 break-words text-slate-600 dark:text-slate-400">{w.pods.length === 1 ? "pod" : "pods"}: {w.pods.join(", ")}</span>}
                <span className="text-slate-600 dark:text-slate-400">evidence {w.cites.map((n) => `[${n}]`).join(" ")}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mt-10" aria-labelledby="timeline">
        <h2 id="timeline" className="text-lg font-semibold">Timeline ({rows.length})</h2>
        {rows.length === 0 ? (
          <p className="mt-2 text-slate-600 dark:text-slate-400">{emptyTimelineMessage(incident.timeline)}</p>
        ) : (
          <ol className="mt-4 divide-y divide-slate-100 dark:divide-slate-900">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-3 text-sm md:grid md:grid-cols-[2.5rem_5rem_5.5rem_6.5rem_minmax(0,1fr)_auto] md:gap-x-3">
                <span className="font-mono text-slate-500">[{r.number}]</span>
                <time className="font-mono">{r.clock}</time>
                <span>
                  <Badge className={TONE_CLASSES[r.tone]}>{TONE_LABEL[r.tone]}</Badge>
                </span>
                <span className="font-mono text-xs text-slate-600 dark:text-slate-400">{r.source}</span>
                <span className="min-w-0 break-words">{r.summary}</span>
                {r.citedBy.length > 0 && <span className="text-xs text-slate-600 dark:text-slate-400">cause {r.citedBy.join(", ")}</span>}
              </li>
            ))}
          </ol>
        )}
        <p className="mt-2 text-xs text-slate-500">Times are UTC.</p>
      </section>
    </>
  );
}

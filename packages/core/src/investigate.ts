import type { Connector } from "./connector.js";
import { redactSecrets } from "./redact.js";
import type { ConnectorError, EvidenceGap, EvidenceInput, InvestigationScope, Timeline } from "./schemas.js";
import { InvestigationScopeSchema } from "./schemas.js";
import { buildTimeline } from "./timeline.js";
import { noopTracer, withSpan, type Tracer } from "./tracing.js";

export interface InvestigateOptions {
  signal?: AbortSignal;
  now?: Date;
  /** Off by default. Spans carry only the validated scope, connector names and counts. */
  tracer?: Tracer;
}

/** Longest gap message kept in a report. */
const MAX_GAP_MESSAGE_LENGTH = 300;

/** Runs all connectors concurrently. A failing connector is reported, not fatal. */
export async function investigate(
  scopeInput: InvestigationScope,
  connectors: Connector[],
  options: InvestigateOptions = {},
): Promise<Timeline> {
  const scope = InvestigationScopeSchema.parse(scopeInput);
  const tracer = options.tracer ?? noopTracer;
  return withSpan(
    tracer,
    "kube-triage.investigate",
    {
      "kube_triage.namespace": scope.namespace,
      "kube_triage.service": scope.service ?? "",
      "kube_triage.connectors": connectors.length,
    },
    async (span) => {
      // Per connector, so a connector that then fails outright is reported once, by its error.
      const reported: EvidenceGap[][] = connectors.map(() => []);
      const results = await Promise.allSettled(
        connectors.map((c, i) =>
          withSpan(
            tracer,
            "kube-triage.connector.collect",
            { "kube_triage.connector": c.name },
            async (cspan) => {
              const evidence = await c.collect(scope, {
                signal: options.signal,
                reportGap: ({ kind, message }) => {
                  const clean = redactSecrets(message);
                  reported[i]?.push({
                    source: c.name,
                    kind,
                    message: clean.length > MAX_GAP_MESSAGE_LENGTH ? `${clean.slice(0, MAX_GAP_MESSAGE_LENGTH)}…` : clean,
                  });
                },
              });
              cspan.setAttribute("kube_triage.evidence_count", evidence.length);
              return evidence;
            },
            span.handle,
          ),
        ),
      );

      const evidence: EvidenceInput[] = [];
      const errors: ConnectorError[] = [];
      const gaps: EvidenceGap[] = [];
      results.forEach((result, i) => {
        const name = connectors[i]?.name ?? "unknown";
        if (result.status === "fulfilled") {
          evidence.push(...result.value);
          gaps.push(...(reported[i] ?? []));
        } else {
          const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
          errors.push({ source: name, message: redactSecrets(message) });
        }
      });

      span.setAttribute("kube_triage.evidence_count", evidence.length);
      span.setAttribute("kube_triage.connector_errors", errors.length);
      return buildTimeline({ scope, evidence, errors, gaps, now: options.now });
    },
  );
}

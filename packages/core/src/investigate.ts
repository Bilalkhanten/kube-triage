import type { Connector } from "./connector.js";
import { redactSecrets } from "./redact.js";
import type { ConnectorError, EvidenceInput, InvestigationScope, Timeline } from "./schemas.js";
import { InvestigationScopeSchema } from "./schemas.js";
import { buildTimeline } from "./timeline.js";
import { noopTracer, withSpan, type Tracer } from "./tracing.js";

export interface InvestigateOptions {
  signal?: AbortSignal;
  now?: Date;
  /** Off by default. Spans carry only the validated scope, connector names and counts. */
  tracer?: Tracer;
}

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
      const results = await Promise.allSettled(
        connectors.map((c) =>
          withSpan(
            tracer,
            "kube-triage.connector.collect",
            { "kube_triage.connector": c.name },
            async (cspan) => {
              const evidence = await c.collect(scope, { signal: options.signal });
              cspan.setAttribute("kube_triage.evidence_count", evidence.length);
              return evidence;
            },
            span.handle,
          ),
        ),
      );

      const evidence: EvidenceInput[] = [];
      const errors: ConnectorError[] = [];
      results.forEach((result, i) => {
        const name = connectors[i]?.name ?? "unknown";
        if (result.status === "fulfilled") {
          evidence.push(...result.value);
        } else {
          const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
          errors.push({ source: name, message: redactSecrets(message) });
        }
      });

      span.setAttribute("kube_triage.evidence_count", evidence.length);
      span.setAttribute("kube_triage.connector_errors", errors.length);
      return buildTimeline({ scope, evidence, errors, now: options.now });
    },
  );
}

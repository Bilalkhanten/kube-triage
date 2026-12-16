import { context, SpanStatusCode, trace, type Span as OtelSpan, type Tracer as OtelApiTracer } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  BasicTracerProvider,
  BatchSpanProcessor,
  type SpanExporter,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { noopTracer, type SpanAttributes, type Tracer, type TraceSpan } from "@kube-triage/core";

/**
 * Adapts an OpenTelemetry tracer to kube-triage's `Tracer`. The core `withSpan` helper has already
 * redacted and capped every attribute and error message, so nothing is added or copied here beyond
 * what it passes in. An error is recorded as a status message, never as an exception with a stack.
 */
export function otelTracer(api: OtelApiTracer): Tracer {
  // Parents are passed back to us as our own TraceSpan objects; map them to the real OTel span.
  const spans = new WeakMap<TraceSpan, OtelSpan>();
  return {
    startSpan(name: string, attributes?: SpanAttributes, parent?: TraceSpan): TraceSpan {
      const parentSpan = parent ? spans.get(parent) : undefined;
      const ctx = parentSpan ? trace.setSpan(context.active(), parentSpan) : undefined;
      const span = api.startSpan(name, attributes ? { attributes } : undefined, ctx);
      const wrapped: TraceSpan = {
        setAttribute: (key, value) => void span.setAttribute(key, value),
        recordError: (message) => void span.setStatus({ code: SpanStatusCode.ERROR, message }),
        end: () => void span.end(),
      };
      spans.set(wrapped, span);
      return wrapped;
    },
  };
}

export interface TelemetryHandle {
  tracer: Tracer;
  /** Flushes queued spans and stops the exporter. Safe to call when tracing is off. */
  shutdown(): Promise<void>;
}

const OFF: TelemetryHandle = { tracer: noopTracer, shutdown: async () => undefined };

/** The SDK reads OTEL_EXPORTER_OTLP_ENDPOINT itself; here it only decides whether tracing is on. */
export function telemetryEnabled(env: Record<string, string | undefined>): boolean {
  const endpoint = env["OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"] ?? env["OTEL_EXPORTER_OTLP_ENDPOINT"];
  return Boolean(endpoint && endpoint.trim()) && env["OTEL_SDK_DISABLED"] !== "true";
}

export interface TelemetryOptions {
  serviceName: string;
  /** Test seam: a processor to use instead of the OTLP exporter. */
  spanProcessor?: SpanProcessor;
  /** Test seam: an exporter to batch spans into instead of OTLP. */
  exporter?: SpanExporter;
}

/**
 * Tracing is off (a no-op tracer, no provider, no network) unless an OTLP endpoint is configured in
 * `env`. When on, spans are exported over OTLP/HTTP using the standard OTEL_* variables. The
 * provider is private to this handle and is not registered globally.
 */
export function createTelemetry(env: Record<string, string | undefined>, options: TelemetryOptions): TelemetryHandle {
  if (!options.spanProcessor && !options.exporter && !telemetryEnabled(env)) return OFF;
  const processor = options.spanProcessor ?? new BatchSpanProcessor(options.exporter ?? new OTLPTraceExporter());
  const provider = new BasicTracerProvider({
    resource: resourceFromAttributes({ "service.name": options.serviceName }),
    spanProcessors: [processor],
  });
  const api = provider.getTracer(options.serviceName);
  return {
    tracer: otelTracer(api),
    shutdown: async () => {
      try {
        await provider.shutdown();
      } catch {
        /* exporting must never fail the command */
      }
    },
  };
}


import { redactSecrets } from "./redact.js";

export type SpanAttributeValue = string | number | boolean;
export type SpanAttributes = Record<string, SpanAttributeValue>;

/** Minimal span surface. An OpenTelemetry adapter can implement it without core depending on OTel. */
export interface TraceSpan {
  setAttribute(key: string, value: SpanAttributeValue): void;
  /** Marks the span failed. The message passed in is already redacted and size-capped. */
  recordError(message: string): void;
  end(): void;
}

export interface Tracer {
  /** `parent`, when given, is a span this tracer returned earlier; the new span becomes its child. */
  startSpan(name: string, attributes?: SpanAttributes, parent?: TraceSpan): TraceSpan;
}

/** Tracing is off by default: this tracer does nothing. */
export const noopTracer: Tracer = {
  startSpan: () => ({ setAttribute: () => undefined, recordError: () => undefined, end: () => undefined }),
};

export const MAX_SPAN_STRING_LENGTH = 200;

function safeString(value: string): string {
  const redacted = redactSecrets(value);
  return redacted.length > MAX_SPAN_STRING_LENGTH ? `${redacted.slice(0, MAX_SPAN_STRING_LENGTH)}…` : redacted;
}

function safeAttributes(attributes: SpanAttributes): SpanAttributes {
  const out: SpanAttributes = {};
  for (const [key, value] of Object.entries(attributes)) {
    out[key] = typeof value === "string" ? safeString(value) : value;
  }
  return out;
}

/** What `withSpan` hands its callback: a guarded `setAttribute`, and a handle to parent child spans. */
export interface TracedSpan extends Pick<TraceSpan, "setAttribute"> {
  /** Undefined when the tracer failed to start the span. Pass it as `parent` to nest a span. */
  handle: TraceSpan | undefined;
}

/**
 * Runs `fn` inside a span. Every string attribute and error message is redacted and capped before
 * it reaches the tracer, and a tracer that throws never affects the traced work.
 */
export async function withSpan<T>(
  tracer: Tracer,
  name: string,
  attributes: SpanAttributes,
  fn: (span: TracedSpan) => Promise<T>,
  parent?: TraceSpan,
): Promise<T> {
  let span: TraceSpan | undefined;
  try {
    span = tracer.startSpan(name, safeAttributes(attributes), parent);
  } catch {
    span = undefined;
  }
  const guarded: TracedSpan = {
    handle: span,
    setAttribute(key: string, value: SpanAttributeValue) {
      try {
        span?.setAttribute(key, typeof value === "string" ? safeString(value) : value);
      } catch {
        /* tracing must never break an investigation */
      }
    },
  };
  try {
    return await fn(guarded);
  } catch (error) {
    try {
      span?.recordError(safeString(error instanceof Error ? error.message : String(error)));
    } catch {
      /* ignore */
    }
    throw error;
  } finally {
    try {
      span?.end();
    } catch {
      /* ignore */
    }
  }
}

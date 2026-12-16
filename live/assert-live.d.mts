export const LOKI_LIVE: { namespace: string; pod: string; otherPod: string; secret: string; errorCount: number };
export function checkLokiEvidence(evidence: unknown, options?: { service?: string }): string[];
export function checkGithubEvidence(evidence: unknown, options?: { token?: string | undefined }): string[];
export const OTEL_LIVE: { namespace: string; serviceName: string; connector: string; secret: string };
export function parseCollectorSpans(text: string): Array<{ name: string; service: unknown; attributes: Record<string, unknown>; error: boolean; traceId: string; parentSpanId: string }>;
export function checkCollectorSpans(text: string, options?: { expectConnectorError?: boolean }): string[];

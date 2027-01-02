import { redactValue, type Connector, type CollectOptions, type Evidence, type InvestigationScope, type Severity } from "@kube-triage/core";
import { isServiceName } from "../service.js";
import { defaultChecks, type Check } from "./checks.js";
import { PrometheusClient, type PrometheusClientOptions, type RangeSeries } from "./client.js";

export interface PrometheusConnectorOptions extends PrometheusClientOptions {
  /** Replaces the default checks. Use this to add error-rate or latency checks for your services. */
  checks?: (scope: InvestigationScope) => Check[];
}

export class PrometheusConnector implements Connector {
  readonly name = "prometheus";
  private readonly client: PrometheusClient;
  private readonly checks: (scope: InvestigationScope) => Check[];

  constructor(options: PrometheusConnectorOptions) {
    this.client = new PrometheusClient(options);
    this.checks = options.checks ?? ((scope) => defaultChecks(scope));
  }

  async collect(scope: InvestigationScope, options: CollectOptions = {}): Promise<Evidence[]> {
    const [checkEvidence, alertEvidence] = await Promise.all([
      this.collectChecks(scope, options.signal),
      this.collectAlerts(scope, options.signal),
    ]);
    // Alert annotations are free-form text.
    return [...checkEvidence, ...alertEvidence].map((e) => redactValue(e));
  }

  private async collectChecks(scope: InvestigationScope, signal?: AbortSignal): Promise<Evidence[]> {
    const from = new Date(scope.from);
    const to = new Date(scope.to);
    const stepSeconds = Math.max(15, Math.ceil((to.getTime() - from.getTime()) / 1000 / 120));

    const perCheck = await Promise.all(
      this.checks(scope).map(async (check) => {
        const series = await this.client.queryRange(check.promql, { from, to, stepSeconds }, signal);
        return series.flatMap((s) => evidenceFromSeries(check, s));
      }),
    );
    return perCheck.flat();
  }

  private async collectAlerts(scope: InvestigationScope, signal?: AbortSignal): Promise<Evidence[]> {
    const alerts = await this.client.alerts(signal);
    return alerts
      .filter((a) => a.state === "firing" && a.labels["namespace"] === scope.namespace && concernsService(a.labels, scope.service))
      .map((a) => {
        const name = a.labels["alertname"] ?? "unknown";
        const subject = a.labels["pod"] ?? a.labels["service"] ?? a.labels["deployment"] ?? scope.namespace;
        return {
          id: `prometheus:alert:${name}:${subject}`,
          source: this.name,
          kind: "prom.alert",
          observedAt: new Date(a.activeAt ?? scope.to).toISOString(),
          severity: alertSeverity(a.labels["severity"]),
          summary: `Alert ${name} is firing${a.annotations["summary"] ? `: ${a.annotations["summary"]}` : ""}`,
          subject: { kind: a.labels["pod"] ? "Pod" : "Namespace", name: subject, namespace: scope.namespace },
          tags: ["alert-firing"],
          data: { labels: a.labels, annotations: a.annotations, value: a.value },
        } satisfies Evidence;
      });
  }
}

/** Severity values that mark an alert as a notice rather than a problem. */
const NOTICE_SEVERITIES = new Set(["info", "informational", "none"]);

/**
 * A notice must stay `info`: such alerts often fire for weeks, and as a warning the oldest one would
 * count as the first problem and stop any later change from being blamed. An unlabelled or unknown
 * severity is still a warning.
 */
function alertSeverity(label: string | undefined): Severity {
  const value = label?.toLowerCase() ?? "";
  if (value === "critical") return "critical";
  return NOTICE_SEVERITIES.has(value) ? "info" : "warning";
}

/** Labels that name the pod or workload an alert is about. */
const WORKLOAD_LABELS = ["pod", "deployment", "statefulset", "daemonset"];

/**
 * Drops an alert only when it names a pod or workload and nothing it names belongs to the service.
 * One that names none cannot be attributed, so it stays: a namespace-wide alert still matters. The
 * `service` label can keep an alert but never drop one, as it often names the scrape job instead.
 */
function concernsService(labels: Record<string, string>, service: string | undefined): boolean {
  if (!service || !WORKLOAD_LABELS.some((label) => labels[label])) return true;
  return [...WORKLOAD_LABELS, "service"].some((label) => isServiceName(labels[label] ?? "", service));
}

function breaches(check: Check, value: number): boolean {
  return Number.isFinite(value) && (check.comparator === ">" ? value > check.threshold : value < check.threshold);
}

function evidenceFromSeries(check: Check, series: RangeSeries): Evidence[] {
  const first = series.values.find(([, v]) => breaches(check, v));
  if (!first) return [];
  const peak = series.values.reduce((p, [, v]) => (Number.isFinite(v) && Math.abs(v) > Math.abs(p) ? v : p), first[1]);
  const subject = series.metric[check.subjectLabel] ?? "unknown";
  const namespace = series.metric["namespace"];
  const peakText = Number.isInteger(peak) ? String(peak) : peak.toFixed(2);

  return [
    {
      id: `prometheus:${check.id}:${subject}`,
      source: "prometheus",
      kind: `prom.check.${check.id}`,
      observedAt: new Date(first[0] * 1000).toISOString(),
      severity: check.severity,
      summary: `${check.title}: ${subject} crossed ${check.comparator} ${check.threshold} (peak ${peakText}${check.unit ?? ""})`,
      subject: { kind: check.subjectKind, name: subject, ...(namespace ? { namespace } : {}) },
      tags: check.tags,
      data: { promql: check.promql, labels: series.metric, peak, threshold: check.threshold },
    },
  ];
}

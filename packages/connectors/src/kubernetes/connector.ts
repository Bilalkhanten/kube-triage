import { createHash } from "node:crypto";
import { redactSecrets, redactValue, type CollectOptions, type Connector, type Evidence, type InvestigationScope, type Severity } from "@kube-triage/core";
import { looksLikeError, logPatternEvidence, type LogEntry } from "../logs.js";
import { isServiceName } from "../service.js";
import { EventSchema, HpaSchema, NodeSchema, PodSchema, PvcSchema, ReplicaSetSchema, type Hpa, type KubeEvent, type KubeNode, type KubeReader, type Pod, type Pvc, type ReplicaSet } from "./reader.js";

const WAITING_REASONS: Record<string, { tags: string[]; severity: Severity }> = {
  CrashLoopBackOff: { tags: ["crash-loop"], severity: "critical" },
  ImagePullBackOff: { tags: ["image-pull-failure"], severity: "critical" },
  ErrImagePull: { tags: ["image-pull-failure"], severity: "critical" },
  InvalidImageName: { tags: ["image-pull-failure"], severity: "critical" },
  CreateContainerConfigError: { tags: ["config-error"], severity: "critical" },
  CreateContainerError: { tags: ["config-error"], severity: "critical" },
};

/** Normal events worth showing because they mark rollouts and lifecycle changes. */
const NOTABLE_NORMAL_REASONS = new Set([
  "Killing",
  "ScalingReplicaSet",
  "SuccessfulCreate",
  "SuccessfulDelete",
  "Scheduled",
]);

const RESTART_THRESHOLD = 3;
/** From this many restarts, the latest termination shown in pod status is not the first failure. */
const UNKNOWN_ONSET_RESTARTS = 2;

export interface KubernetesConnectorOptions {
  reader: KubeReader;
  /** Read recent logs of unhealthy pods. Only takes effect when the reader can read logs. */
  podLogs?: { tailLines?: number; maxPods?: number };
}

export class KubernetesConnector implements Connector {
  readonly name = "kubernetes";
  private readonly reader: KubeReader;
  private readonly podLogs: { tailLines: number; maxPods: number } | undefined;

  constructor(options: KubernetesConnectorOptions) {
    this.reader = options.reader;
    this.podLogs = options.podLogs ? { tailLines: options.podLogs.tailLines ?? 200, maxPods: options.podLogs.maxPods ?? 5 } : undefined;
  }

  async collect(scope: InvestigationScope, options: CollectOptions = {}): Promise<Evidence[]> {
    // Extra context: if these cannot be listed (for example RBAC), keep the rest and say what is missing.
    const optional = (list: ((ns: string, signal?: AbortSignal) => Promise<unknown[]>) | undefined, missing: string) =>
      list
        ? list(scope.namespace, options.signal).catch((error: unknown) => {
            options.reportGap?.({ kind: "failed", message: `${missing}: ${describeApiError(error)}` });
            return [];
          })
        : Promise.resolve([]);
    const [rawPods, rawEvents, rawReplicaSets, rawPvcs, rawHpas, rawNodes] = await Promise.all([
      this.reader.listPods(scope.namespace, options.signal),
      this.reader.listEvents(scope.namespace, options.signal),
      optional(this.reader.listReplicaSets?.bind(this.reader), "Could not list ReplicaSets, so pods may not be grouped under their Deployment"),
      optional(this.reader.listPersistentVolumeClaims?.bind(this.reader), "Could not list PersistentVolumeClaims, so Pending claims were not checked"),
      optional(this.reader.listHorizontalPodAutoscalers?.bind(this.reader), "Could not list HorizontalPodAutoscalers, so autoscalers at their maximum were not checked"),
      this.reader.listNodes
        ? this.reader.listNodes(options.signal).catch((error: unknown) => {
            // Nodes are cluster-scoped, so being refused is normal when RBAC is limited to namespaces.
            options.reportGap?.(
              statusOf(error) === 403
                ? { kind: "limitation", message: "Node pressure was not checked: this identity may not list nodes, which is expected when RBAC is limited to namespaces." }
                : { kind: "failed", message: `Could not list nodes, so node pressure was not checked: ${describeApiError(error)}` },
            );
            return [];
          })
        : Promise.resolve([]),
    ]);
    const pvcs = rawPvcs.flatMap((r) => {
      const parsed = PvcSchema.safeParse(r);
      return parsed.success ? [parsed.data] : [];
    });
    const hpas = rawHpas.flatMap((r) => {
      const parsed = HpaSchema.safeParse(r);
      return parsed.success ? [parsed.data] : [];
    });
    const nodes = rawNodes.flatMap((r) => {
      const parsed = NodeSchema.safeParse(r);
      return parsed.success ? [parsed.data] : [];
    });
    const pods = rawPods.map((p) => PodSchema.parse(p)).filter((p) => matchesService(p.metadata.name, p.metadata.labels, scope.service));
    const events = rawEvents.map((e) => EventSchema.parse(e));
    const replicaSets = rawReplicaSets.flatMap((r) => {
      const parsed = ReplicaSetSchema.safeParse(r);
      return parsed.success ? [parsed.data] : [];
    });
    const owners = ownerResolver(pods, replicaSets);

    const logEvidence = this.podLogs && this.reader.readPodLog ? await this.readLogs(pods, scope, options.signal) : [];

    // Event messages, pod status text and log lines are free-form and can contain secrets.
    return [
      ...pods.flatMap((p) => podEvidence(p, scope)),
      ...eventEvidence(events, scope),
      ...pvcs.flatMap((c) => pvcEvidence(c, scope)),
      ...hpas.flatMap((h) => hpaEvidence(h, scope)),
      ...nodeEvidence(nodes, pods, scope),
      ...logEvidence,
    ].map((e) => redactValue(withWorkload(e, owners)));
  }

  /** Reads the logs of a few unhealthy pods and keeps only their error lines. */
  private async readLogs(pods: Pod[], scope: InvestigationScope, signal?: AbortSignal): Promise<Evidence[]> {
    const config = this.podLogs as { tailLines: number; maxPods: number };
    const read = this.reader.readPodLog as NonNullable<KubeReader["readPodLog"]>;
    const from = Date.parse(scope.from);
    const to = Date.parse(scope.to);
    const out: Evidence[] = [];
    let truncated = false;

    const targets = pods.flatMap((pod) => logTargets(pod, scope).map((t) => ({ pod: pod.metadata.name, ...t }))).slice(0, config.maxPods);
    for (const t of targets) {
      let text: string;
      try {
        text = await readWithFallback(read, { namespace: scope.namespace, pod: t.pod, container: t.container, previous: t.previous, tailLines: config.tailLines }, signal);
      } catch (error) {
        // A pod whose logs cannot be read (permission, no instance at all) must not hide the rest.
        out.push({
          id: `kubernetes:pod:${t.pod}:${t.container}:log-unavailable`,
          source: "kubernetes",
          kind: "k8s.pod.log-unavailable",
          observedAt: new Date(to).toISOString(),
          severity: "info",
          summary: `Could not read logs of ${t.container} in ${t.pod}: ${redactSecrets(error instanceof Error ? error.message : String(error))}`.slice(0, 300),
          subject: { kind: "Pod", name: t.pod, namespace: scope.namespace },
          tags: [],
          data: { container: t.container, previous: t.previous },
        });
        continue;
      }
      const lines = text.split("\n").filter(Boolean);
      if (lines.length >= config.tailLines) truncated = true;
      const entries: LogEntry[] = [];
      for (const raw of lines) {
        const { timeMs, line } = parseLogLine(raw, to);
        if (timeMs < from || timeMs > to || !looksLikeError(line)) continue;
        entries.push({ timeMs, line, pod: t.pod });
      }
      out.push(...logPatternEvidence({ source: "kubernetes", kind: "k8s.pod.log-pattern", scope, entries, truncated }));
    }
    return out;
  }
}

/** The HTTP status of a failed API call, when the client library provides one. */
function statusOf(error: unknown): number | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "number" ? code : undefined;
}

/**
 * A short reason for a failed API call. The client library's message holds the whole response,
 * headers included, so only the status and the API server's own message are kept.
 */
function describeApiError(error: unknown): string {
  const status = statusOf(error);
  if (status === undefined) return redactSecrets(error instanceof Error ? error.message : String(error));
  let body = (error as { body?: unknown }).body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      body = undefined;
    }
  }
  const message = (body as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" ? `HTTP ${status}: ${redactSecrets(message)}` : `HTTP ${status}`;
}

type Workload = { kind: string; name: string };

/**
 * Pod -> ReplicaSet -> Deployment through controller owner references. A Pod owned directly by a
 * StatefulSet, DaemonSet or Job is its own workload's member; a ReplicaSet with no Deployment owner
 * is itself the workload. Anything that cannot be resolved stays ungrouped.
 */
function ownerResolver(pods: Pod[], replicaSets: ReplicaSet[]): (kind: string, name: string) => Workload | undefined {
  const controller = (refs: Array<{ kind: string; name: string; controller?: boolean | undefined }> | undefined) =>
    refs?.find((r) => r.controller) ?? (refs?.length === 1 ? refs[0] : undefined);
  const rsOwner = new Map(replicaSets.map((r) => [r.metadata.name, controller(r.metadata.ownerReferences)]));
  const podOwner = new Map(pods.map((p) => [p.metadata.name, controller(p.metadata.ownerReferences)]));
  // A ReplicaSet we never saw (listing failed or it is gone) is not guessed at.
  const fromReplicaSet = (name: string): Workload | undefined => {
    if (!rsOwner.has(name)) return undefined;
    const owner = rsOwner.get(name);
    return owner?.kind === "Deployment" ? { kind: "Deployment", name: owner.name } : { kind: "ReplicaSet", name };
  };
  return (kind, name) => {
    if (kind === "Pod") {
      const owner = podOwner.get(name);
      if (!owner) return undefined;
      return owner.kind === "ReplicaSet" ? fromReplicaSet(owner.name) : { kind: owner.kind, name: owner.name };
    }
    if (kind === "ReplicaSet") return fromReplicaSet(name);
    if (kind === "Deployment" || kind === "StatefulSet" || kind === "DaemonSet") return { kind, name };
    return undefined;
  };
}

function withWorkload(e: Evidence, owners: (kind: string, name: string) => Workload | undefined): Evidence {
  const workload = owners(e.subject.kind, e.subject.name);
  return workload ? { ...e, workload } : e;
}

type LogRead = NonNullable<KubeReader["readPodLog"]>;

/**
 * The kubelet can answer a read of a previous instance with a 200 whose body is only
 * "unable to retrieve container logs for containerd://...", for example once the old container is
 * garbage-collected. That is not log content, so it is treated like a failed read.
 */
const LOG_RETRIEVAL_FAILURE = /^unable to retrieve container logs for /i;

/**
 * Reads the previous instance first and falls back to the current one when that yields nothing
 * usable. If the current instance has no logs either, the original failure is reported.
 */
async function readWithFallback(read: LogRead, request: Parameters<LogRead>[0], signal?: AbortSignal): Promise<string> {
  if (!request.previous) return read(request, signal);
  let failure: Error;
  try {
    const text = await read(request, signal);
    if (!LOG_RETRIEVAL_FAILURE.test(text.trim())) return text;
    failure = new Error(text.trim());
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error));
  }
  let current: string;
  try {
    current = await read({ ...request, previous: false }, signal);
  } catch {
    throw failure;
  }
  if (current.trim() === "") throw failure;
  return current;
}

function matchesService(name: string, labels: Record<string, string> | undefined, service?: string): boolean {
  if (!service) return true;
  return (
    isServiceName(name, service) ||
    labels?.["app"] === service ||
    labels?.["app.kubernetes.io/name"] === service
  );
}

function podEvidence(pod: Pod, scope: InvestigationScope): Evidence[] {
  const out: Evidence[] = [];
  const name = pod.metadata.name;
  const subject = { kind: "Pod", name, namespace: scope.namespace };
  const fallbackTime = pod.status?.startTime ?? new Date(scope.to);

  for (const cs of pod.status?.containerStatuses ?? []) {
    if (settledBeforeWindow(cs, scope)) {
      out.push(...settledEvidence(name, cs, subject));
      continue;
    }

    const waiting = cs.state?.waiting;
    const waitingRule = waiting?.reason ? WAITING_REASONS[waiting.reason] : undefined;
    const lastTerminated = cs.lastState?.terminated ?? cs.state?.terminated;
    const onset = unknownOnset(pod, cs, scope);

    if (waiting?.reason && waitingRule) {
      out.push({
        id: `kubernetes:pod:${name}:${cs.name}:waiting:${waiting.reason}`,
        source: "kubernetes",
        kind: "k8s.pod.container-state",
        observedAt: (lastTerminated?.finishedAt ?? fallbackTime).toISOString(),
        ...onset,
        severity: waitingRule.severity,
        summary: `Container ${cs.name} in ${name} is ${waiting.reason}${waiting.message ? `: ${waiting.message}` : ""}`,
        subject,
        tags: waitingRule.tags,
        data: { container: cs.name, reason: waiting.reason, restartCount: cs.restartCount },
      });
    }

    // Between restarts the current state is itself a termination and can be newer than lastState
    // (for example OOMKilled now, an ordinary error exit before). Report both, not only one.
    const terminations = [cs.state?.terminated, cs.lastState?.terminated].filter((t): t is NonNullable<typeof t> => !!t);
    const seen = new Set<string>();
    for (const t of terminations) {
      const oom = t.reason === "OOMKilled";
      if (!oom && (t.exitCode ?? 0) === 0) continue;
      const id = `kubernetes:pod:${name}:${cs.name}:terminated:${oom ? "OOMKilled" : (t.reason ?? "Error")}`;
      if (seen.has(id)) continue;
      seen.add(id);
      if (oom) {
        out.push({
          id,
          source: "kubernetes",
          kind: "k8s.pod.container-terminated",
          observedAt: (t.finishedAt ?? fallbackTime).toISOString(),
          ...onset,
          severity: "critical",
          summary: `Container ${cs.name} in ${name} was OOMKilled (exit code ${t.exitCode ?? "unknown"})`,
          subject,
          tags: ["oom-killed"],
          data: { container: cs.name, exitCode: t.exitCode, restartCount: cs.restartCount },
        });
      } else {
        out.push({
          id,
          source: "kubernetes",
          kind: "k8s.pod.container-terminated",
          observedAt: (t.finishedAt ?? fallbackTime).toISOString(),
          ...onset,
          severity: "warning",
          summary: `Container ${cs.name} in ${name} exited with code ${t.exitCode}${t.reason ? ` (${t.reason})` : ""}`,
          subject,
          tags: ["container-error"],
          data: { container: cs.name, exitCode: t.exitCode, reason: t.reason },
        });
      }
    }

    if (cs.restartCount >= RESTART_THRESHOLD) {
      out.push({
        id: `kubernetes:pod:${name}:${cs.name}:restarts`,
        source: "kubernetes",
        kind: "k8s.pod.restarts",
        observedAt: new Date(scope.to).toISOString(),
        ...onset,
        severity: "warning",
        summary: `Container ${cs.name} in ${name} has restarted ${cs.restartCount} times`,
        subject,
        tags: ["restarts"],
        data: { container: cs.name, restartCount: cs.restartCount },
      });
    }
  }

  for (const cond of pod.status?.conditions ?? []) {
    if (cond.type === "PodScheduled" && cond.status === "False") {
      out.push({
        id: `kubernetes:pod:${name}:unschedulable`,
        source: "kubernetes",
        kind: "k8s.pod.condition",
        observedAt: (cond.lastTransitionTime ?? fallbackTime).toISOString(),
        severity: "critical",
        summary: `Pod ${name} cannot be scheduled${cond.message ? `: ${cond.message}` : ""}`,
        subject,
        tags: ["unschedulable"],
        data: { reason: cond.reason },
      });
    }
    if (cond.type === "Ready" && cond.status === "False" && pod.status?.phase === "Running") {
      out.push({
        id: `kubernetes:pod:${name}:not-ready`,
        source: "kubernetes",
        kind: "k8s.pod.condition",
        observedAt: (cond.lastTransitionTime ?? fallbackTime).toISOString(),
        severity: "warning",
        summary: `Pod ${name} is running but not ready${cond.reason ? ` (${cond.reason})` : ""}`,
        subject,
        tags: ["not-ready"],
        data: { reason: cond.reason, message: cond.message },
      });
    }
  }
  return out;
}

type ContainerStatus = NonNullable<NonNullable<Pod["status"]>["containerStatuses"]>[number];

/**
 * Running now, with its latest termination before the window: nothing has ended it inside the window.
 * Pod status keeps that termination indefinitely, so it must not read as a present problem.
 */
function settledBeforeWindow(cs: ContainerStatus, scope: InvestigationScope): boolean {
  const ended = cs.lastState?.terminated?.finishedAt;
  return !cs.state?.waiting && !cs.state?.terminated && ended !== undefined && ended.getTime() < Date.parse(scope.from);
}

/** History worth showing, but as information only: untagged, so no cause rests on it. */
function settledEvidence(pod: string, cs: ContainerStatus, subject: Evidence["subject"]): Evidence[] {
  const last = cs.lastState?.terminated;
  const failed = last?.reason === "OOMKilled" || (last?.exitCode ?? 0) !== 0;
  if (!last?.finishedAt || (!failed && cs.restartCount < RESTART_THRESHOLD)) return [];
  const how = `${last.reason ? `${last.reason}, ` : ""}exit code ${last.exitCode ?? "unknown"}`;
  return [
    {
      id: `kubernetes:pod:${pod}:${cs.name}:earlier-termination`,
      source: "kubernetes",
      kind: "k8s.pod.earlier-termination",
      observedAt: last.finishedAt.toISOString(),
      severity: "info",
      summary: `Container ${cs.name} in ${pod} last terminated before this window (${how}) and is running now; restarts in total: ${cs.restartCount}`,
      subject,
      tags: [],
      data: { container: cs.name, reason: last.reason, exitCode: last.exitCode, restartCount: cs.restartCount },
    },
  ];
}

/**
 * Pod status keeps only the latest termination. For a container that is failing now and has
 * restarted repeatedly, the failures may go back as far as the pod itself. Old restarts of a
 * container that has since recovered say nothing about the present, so they are left alone.
 */
function unknownOnset(
  pod: Pod,
  cs: ContainerStatus,
  scope: InvestigationScope,
): { earliestOnset?: string } {
  const startTime = pod.status?.startTime;
  if (!startTime || cs.restartCount < UNKNOWN_ONSET_RESTARTS) return {};
  const current = cs.state?.terminated;
  const last = cs.lastState?.terminated;
  const notReady = pod.status?.conditions?.some((c) => c.type === "Ready" && c.status === "False");
  const failing =
    cs.state?.waiting?.reason === "CrashLoopBackOff" ||
    (current !== undefined && (current.exitCode ?? 0) !== 0) ||
    // Caught running between two crashes.
    (notReady === true && (last?.exitCode ?? 0) !== 0 && (last?.finishedAt?.getTime() ?? 0) >= Date.parse(scope.from));
  return failing ? { earliestOnset: startTime.toISOString() } : {};
}

/** A claim named like a StatefulSet volume (`data-checkout-0`) belongs to that service too. */
function claimMatchesService(name: string, labels: Record<string, string> | undefined, service?: string): boolean {
  if (!service) return true;
  return matchesService(name, labels, service) || name.endsWith(`-${service}`) || new RegExp(`-${escapeRegExp(service)}-\\d+$`).test(name);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function clampTime(date: Date | undefined, scope: InvestigationScope): string {
  const from = Date.parse(scope.from);
  const to = Date.parse(scope.to);
  const t = date ? date.getTime() : to;
  return new Date(Math.min(Math.max(t, from), to)).toISOString();
}

function pvcEvidence(pvc: Pvc, scope: InvestigationScope): Evidence[] {
  if (pvc.status?.phase !== "Pending") return [];
  const name = pvc.metadata.name;
  if (!claimMatchesService(name, pvc.metadata.labels, scope.service)) return [];
  // A claim created after the window cannot explain anything inside it.
  if (pvc.metadata.creationTimestamp && pvc.metadata.creationTimestamp.getTime() > Date.parse(scope.to)) return [];
  const storageClass = pvc.spec?.storageClassName;
  return [
    {
      id: `kubernetes:pvc:${name}:pending`,
      source: "kubernetes",
      kind: "k8s.pvc.pending",
      observedAt: clampTime(pvc.metadata.creationTimestamp, scope),
      severity: "warning",
      summary: `PersistentVolumeClaim ${name} is still Pending${storageClass ? ` (storage class ${storageClass})` : " (no storage class set)"}`,
      subject: { kind: "PersistentVolumeClaim", name, namespace: scope.namespace },
      tags: ["pvc-pending"],
      data: { storageClass },
    },
  ];
}

function hpaEvidence(hpa: Hpa, scope: InvestigationScope): Evidence[] {
  const name = hpa.metadata.name;
  const target = hpa.spec.scaleTargetRef;
  if (scope.service && !matchesService(target?.name ?? name, hpa.metadata.labels, scope.service) && !matchesService(name, hpa.metadata.labels, scope.service)) return [];
  const max = hpa.spec.maxReplicas;
  const current = hpa.status?.currentReplicas;
  const desired = hpa.status?.desiredReplicas;
  const limited = hpa.status?.conditions?.find((c) => c.type === "ScalingLimited" && c.status === "True" && c.reason === "TooManyReplicas");
  // A real HPA caps its own desiredReplicas at the maximum, so the reliable signal is the
  // ScalingLimited condition. An autoscaler that merely sits at max, satisfied, is healthy.
  const wantsMore = current !== undefined && desired !== undefined && current >= max && desired > max;
  if (!limited && !wantsMore) return [];
  return [
    {
      id: `kubernetes:hpa:${name}:at-max`,
      source: "kubernetes",
      kind: "k8s.hpa.at-max",
      observedAt: clampTime(limited?.lastTransitionTime, scope),
      severity: "warning",
      summary: `HorizontalPodAutoscaler ${name} is at its maximum of ${max} replicas and wants more${target?.name ? ` (target ${target.kind ?? "workload"} ${target.name})` : ""}`,
      subject: { kind: "HorizontalPodAutoscaler", name, namespace: scope.namespace },
      tags: ["hpa-maxed"],
      data: { maxReplicas: max, currentReplicas: current, desiredReplicas: desired },
    },
  ];
}

const PRESSURE_CONDITIONS = ["MemoryPressure", "DiskPressure", "PIDPressure"];

/** Pressure conditions that are True on nodes hosting the pods in scope. Other nodes are not reported. */
function nodeEvidence(nodes: KubeNode[], pods: Pod[], scope: InvestigationScope): Evidence[] {
  const hosting = new Set(pods.flatMap((p) => (p.spec?.nodeName ? [p.spec.nodeName] : [])));
  return nodes
    .filter((n) => hosting.has(n.metadata.name))
    .flatMap((node) =>
      (node.status?.conditions ?? [])
        .filter((c) => PRESSURE_CONDITIONS.includes(c.type) && c.status === "True")
        // A pressure that began after the window cannot explain anything inside it.
        .filter((c) => !c.lastTransitionTime || c.lastTransitionTime.getTime() <= Date.parse(scope.to))
        .map((c): Evidence => ({
          id: `kubernetes:node:${node.metadata.name}:${c.type}`,
          source: "kubernetes",
          kind: "k8s.node.pressure",
          observedAt: clampTime(c.lastTransitionTime, scope),
          severity: "warning",
          summary: `Node ${node.metadata.name} reports ${c.type}${c.reason ? ` (${c.reason})` : ""} and hosts affected pods`,
          subject: { kind: "Node", name: node.metadata.name },
          tags: ["node-pressure"],
          data: { condition: c.type, reason: c.reason },
        })),
    );
}

function eventTime(e: KubeEvent): Date | undefined {
  return e.eventTime ?? e.lastTimestamp ?? e.firstTimestamp ?? e.metadata?.creationTimestamp;
}

function eventTags(e: KubeEvent): string[] {
  const reason = e.reason ?? "";
  const message = e.message ?? "";
  const tags: string[] = [];
  if (reason === "FailedScheduling") tags.push("unschedulable");
  if (reason === "BackOff" && /restarting failed container/i.test(message)) tags.push("crash-loop");
  if (/ErrImagePull|ImagePullBackOff|Failed to pull image/i.test(`${reason} ${message}`)) tags.push("image-pull-failure");
  if (reason === "Unhealthy") tags.push("probe-failure");
  if (reason === "OOMKilling" || /out of memory/i.test(message)) tags.push("oom-killed");
  if (reason === "FailedMount" || reason === "FailedAttachVolume") tags.push("mount-failure");
  if (reason === "Evicted") tags.push("evicted");
  // A Deployment scaling ReplicaSets is how rollouts show up. It also happens on plain scaling,
  // so correlation treats it as weaker evidence than a recorded deployment.
  if (reason === "ScalingReplicaSet") tags.push("rollout");
  return tags;
}

/**
 * Repeats of one reason on one object are one fact, except for scaling: a rollout, its scale-downs
 * and a rollback all share the reason, and only the message tells them apart. Folding them together
 * would leave only the newest, which can come after the problem an earlier one caused.
 */
function eventId(kind: string, name: string, reason: string, message: string | undefined): string {
  const id = `kubernetes:event:${kind}:${name}:${reason}`;
  if (reason !== "ScalingReplicaSet" || !message) return id;
  return `${id}:${createHash("sha1").update(message).digest("hex").slice(0, 10)}`;
}

type Occurrences = { first: Date; last: Date; count: number };

/**
 * When an event happened and how often. An aggregated event counts repeats in `count` or `series`
 * and keeps both ends; a single one has one time.
 */
function occurrences(e: KubeEvent): Occurrences | undefined {
  const count = e.series?.count ?? e.count ?? 1;
  const time = eventTime(e);
  if (count <= 1) return time && { first: time, last: time, count };
  const last = e.series?.lastObservedTime ?? e.lastTimestamp ?? time;
  if (!last) return undefined;
  return { first: e.firstTimestamp ?? e.eventTime ?? e.metadata?.creationTimestamp ?? last, last, count };
}

/**
 * Warnings are placed where they started, not where they last repeated: a failure that is still going
 * on would otherwise look newer than the change that caused it, or than a change that followed it.
 * One that began before the window is placed at the window's start. Normal events mark changes and
 * keep their own time.
 */
function eventEvidence(events: KubeEvent[], scope: InvestigationScope): Evidence[] {
  const from = Date.parse(scope.from);
  const to = Date.parse(scope.to);
  const normal: Evidence[] = [];
  // Several events can report one fact (one reason on one object), so their spans are combined here:
  // the timeline keeps only the newest entry of an id, which would lose the earliest start.
  const warnings = new Map<string, Occurrences & { latest: KubeEvent; tags: Set<string> }>();

  for (const e of events) {
    const objectName = e.involvedObject.name;
    if (!objectName || !e.reason) continue;
    if (scope.service && !matchesService(objectName, undefined, scope.service)) continue;
    const id = eventId(e.involvedObject.kind ?? "Object", objectName, e.reason, e.message);

    if (e.type !== "Warning") {
      const time = eventTime(e);
      if (!NOTABLE_NORMAL_REASONS.has(e.reason) || !time || time.getTime() < from || time.getTime() > to) continue;
      const times = e.count && e.count > 1 ? ` (x${e.count})` : "";
      normal.push(eventEntry(id, e, scope, { observedAt: time, severity: "info", suffix: times, tags: eventTags(e), data: { count: e.count } }));
      continue;
    }

    const seen = occurrences(e);
    if (!seen || seen.last.getTime() < from || seen.first.getTime() > to) continue;
    const known = warnings.get(id);
    if (!known) {
      warnings.set(id, { ...seen, latest: e, tags: new Set(eventTags(e)) });
      continue;
    }
    if (seen.first < known.first) known.first = seen.first;
    if (seen.last >= known.last) {
      known.last = seen.last;
      known.latest = e;
    }
    known.count += seen.count;
    for (const tag of eventTags(e)) known.tags.add(tag);
  }

  const aggregated = [...warnings].map(([id, w]) => {
    const early = w.first.getTime() < from ? ", began before this window" : "";
    const suffix = w.count > 1 ? ` (x${w.count} from ${w.first.toISOString()} to ${w.last.toISOString()}${early})` : "";
    return eventEntry(id, w.latest, scope, {
      observedAt: new Date(Math.max(w.first.getTime(), from)),
      severity: "warning",
      suffix,
      tags: [...w.tags],
      data: { count: w.count, firstSeen: w.first.toISOString(), lastSeen: w.last.toISOString() },
    });
  });
  return [...normal, ...aggregated];
}

function eventEntry(
  id: string,
  e: KubeEvent,
  scope: InvestigationScope,
  shown: { observedAt: Date; severity: Severity; suffix: string; tags: string[]; data: Record<string, unknown> },
): Evidence {
  const kind = e.involvedObject.kind ?? "Object";
  const name = e.involvedObject.name as string;
  return {
    id,
    source: "kubernetes",
    kind: "k8s.event",
    observedAt: shown.observedAt.toISOString(),
    severity: shown.severity,
    summary: `${kind} ${name}: ${e.reason}${e.message ? ` - ${e.message}` : ""}${shown.suffix}`,
    subject: { kind, name, namespace: scope.namespace },
    tags: shown.tags,
    data: { reason: e.reason, type: e.type, ...shown.data },
  };
}

/** Containers whose logs are worth reading: crashing, restarted, or last exited with an error. */
function logTargets(pod: Pod, scope: InvestigationScope): Array<{ container: string; previous: boolean }> {
  const targets: Array<{ container: string; previous: boolean }> = [];
  const notReady = pod.status?.conditions?.some((c) => c.type === "Ready" && c.status === "False");
  for (const cs of pod.status?.containerStatuses ?? []) {
    // The previous instance ended before the window, so only the current one can explain anything.
    if (settledBeforeWindow(cs, scope)) {
      if (notReady) targets.push({ container: cs.name, previous: false });
      continue;
    }
    const lastExit = cs.lastState?.terminated ?? cs.state?.terminated;
    const failedExit = lastExit !== undefined && (lastExit.exitCode ?? 0) !== 0;
    const crashing = cs.state?.waiting?.reason === "CrashLoopBackOff";
    if (!failedExit && !crashing && cs.restartCount < 1) continue;
    // The crashed instance holds the explanation; the current one may have just started.
    targets.push({ container: cs.name, previous: cs.restartCount > 0 || cs.lastState?.terminated !== undefined });
  }
  return targets;
}

const TIMESTAMPED = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\s(.*)$/;

/** Splits "2026-01-01T10:20:00.123Z message" into time and message; unstamped lines get a fallback time. */
function parseLogLine(raw: string, fallbackMs: number): { timeMs: number; line: string } {
  const m = TIMESTAMPED.exec(raw);
  if (!m) return { timeMs: fallbackMs, line: raw };
  const t = Date.parse(m[1] as string);
  return { timeMs: Number.isNaN(t) ? fallbackMs : t, line: m[2] as string };
}

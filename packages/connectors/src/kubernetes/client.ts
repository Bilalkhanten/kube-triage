import { AppsV1Api, AutoscalingV2Api, CoreV1Api, KubeConfig, Observable, type ConfigurationOptions } from "@kubernetes/client-node";
import type { KubeReader, PodLogRequest } from "./reader.js";

/** Hard cap on bytes read per container log, whatever the tail length. */
const MAX_LOG_BYTES = 64 * 1024;

/** The client library sets no deadline of its own, so every request gets this one. */
const DEFAULT_TIMEOUT_MS = 30_000;

export interface KubeClientOptions {
  /** Also read pod logs. Needs the `pods/log` get permission. Off by default. */
  podLogs?: boolean;
  /** Path to a kubeconfig file. Defaults to the usual lookup (KUBECONFIG, ~/.kube/config, in-cluster). */
  kubeconfigPath?: string;
  context?: string;
  /** Longest one request may take, including reading the response. Defaults to 30 seconds. */
  timeoutMs?: number;
}

/**
 * Runs one API request under a deadline and the caller's signal. The generated client has no
 * signal parameter; a per-call middleware is how one reaches the underlying request.
 */
async function bounded<T>(what: string, timeoutMs: number, signal: AbortSignal | undefined, call: (options: ConfigurationOptions) => Promise<T>): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    return await call({
      middleware: [
        {
          pre: (context) => {
            context.setSignal(combined);
            return new Observable(Promise.resolve(context));
          },
          post: (response) => new Observable(Promise.resolve(response)),
        },
      ],
      middlewareMergeStrategy: "append",
    });
  } catch (error) {
    // The library reports an abort as a bare "operation was aborted", which does not say what hung.
    if (timeout.aborted && !signal?.aborted) throw new Error(`Kubernetes API did not answer within ${timeoutMs} ms (${what})`, { cause: error });
    throw error;
  }
}

/** Adapter over the official client. Exposes list calls only. */
export function createKubeReader(options: KubeClientOptions = {}): KubeReader {
  const kc = new KubeConfig();
  if (options.kubeconfigPath) kc.loadFromFile(options.kubeconfigPath);
  else kc.loadFromDefault();
  if (options.context) kc.setCurrentContext(options.context);
  const core = kc.makeApiClient(CoreV1Api);
  const apps = kc.makeApiClient(AppsV1Api);
  const autoscaling = kc.makeApiClient(AutoscalingV2Api);

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const readPodLog = async (r: PodLogRequest, signal?: AbortSignal): Promise<string> =>
    bounded("read pod log", timeoutMs, signal, (o) =>
      core.readNamespacedPodLog(
        {
          name: r.pod,
          namespace: r.namespace,
          container: r.container,
          previous: r.previous,
          tailLines: r.tailLines,
          limitBytes: MAX_LOG_BYTES,
          timestamps: true,
        },
        o,
      ),
    );

  return {
    ...(options.podLogs ? { readPodLog } : {}),
    async listPods(namespace, signal) {
      const res = await bounded("list pods", timeoutMs, signal, (o) => core.listNamespacedPod({ namespace }, o));
      return res.items;
    },
    async listReplicaSets(namespace, signal) {
      const res = await bounded("list replicasets", timeoutMs, signal, (o) => apps.listNamespacedReplicaSet({ namespace }, o));
      return res.items;
    },
    async listPersistentVolumeClaims(namespace, signal) {
      const res = await bounded("list persistentvolumeclaims", timeoutMs, signal, (o) => core.listNamespacedPersistentVolumeClaim({ namespace }, o));
      return res.items;
    },
    async listHorizontalPodAutoscalers(namespace, signal) {
      const res = await bounded("list horizontalpodautoscalers", timeoutMs, signal, (o) => autoscaling.listNamespacedHorizontalPodAutoscaler({ namespace }, o));
      return res.items;
    },
    async listNodes(signal) {
      const res = await bounded("list nodes", timeoutMs, signal, (o) => core.listNode({}, o));
      return res.items;
    },
    async listEvents(namespace, signal) {
      const res = await bounded("list events", timeoutMs, signal, (o) => core.listNamespacedEvent({ namespace }, o));
      return res.items;
    },
  };
}

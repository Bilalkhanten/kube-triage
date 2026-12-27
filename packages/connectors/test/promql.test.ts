import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultChecks } from "../src/index.js";

// Runs the default checks through the real PromQL engine on synthetic series. Set PROMTOOL to the
// path of a `promtool` binary; without it these are skipped.
const promtool = process.env["PROMTOOL"];

const checks = defaultChecks({ namespace: "shop", service: "checkout" });
const promql = (id: string) => checks.find((c) => c.id === id)!.promql;

/** A series that starts at `start` and grows by `step` every minute. */
const series = (metric: string, labels: Record<string, string>, start: number, step = 0) => ({
  series: `${metric}{${Object.entries({ namespace: "shop", ...labels })
    .map(([k, v]) => `${k}="${v}"`)
    .join(",")}}`,
  values: `${start}+${step}x15`,
});
const memory = (pod: string, container: string, bytes: number) => series("container_memory_working_set_bytes", { pod, container }, bytes);
const limit = (pod: string, container: string, bytes: number, instance = "ksm-0") =>
  series("kube_pod_container_resource_limits", { pod, container, resource: "memory", instance }, bytes);
const cpu = (pod: string, container: string, throttledPerMinute: number, periodsPerMinute: number) => [
  series("container_cpu_cfs_throttled_periods_total", { pod, container }, 0, throttledPerMinute),
  series("container_cpu_cfs_periods_total", { pod, container }, 0, periodsPerMinute),
];

/** Evaluates one expression at minute 10; promtool exits non-zero when the samples differ. */
function expectSamples(expr: string, input: Array<{ series: string; values: string }>, expected: Record<string, number>): void {
  const dir = mkdtempSync(join(tmpdir(), "kube-triage-promql-"));
  try {
    // JSON is valid YAML, which spares a YAML dependency.
    const file = join(dir, "test.yml");
    const exp_samples = Object.entries(expected).map(([pod, value]) => ({ labels: `{pod="${pod}"}`, value }));
    writeFileSync(
      file,
      JSON.stringify({
        tests: [{ interval: "1m", input_series: input, promql_expr_test: [{ expr: `round(${expr}, 0.001)`, eval_time: "10m", exp_samples }] }],
      }),
    );
    try {
      execFileSync(promtool!, ["test", "rules", file], { stdio: "pipe" });
    } catch (error) {
      const e = error as { stdout?: Buffer; stderr?: Buffer; message: string };
      expect.fail(`${e.message}\n${e.stdout?.toString() ?? ""}${e.stderr?.toString() ?? ""}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(!promtool)("default checks evaluated by promtool", () => {
  it("compares each container's memory with its own limit", () => {
    expectSamples(
      promql("memory-near-limit"),
      [
        // A sidecar with a large limit must not hide the app close to its own.
        memory("checkout-a", "app", 95),
        memory("checkout-a", "sidecar", 10),
        limit("checkout-a", "app", 100),
        limit("checkout-a", "sidecar", 1000),
        // A container with no limit must not be measured against the sidecar's.
        memory("checkout-b", "app", 2000),
        memory("checkout-b", "sidecar", 10),
        limit("checkout-b", "sidecar", 100),
        // The same limit scraped twice must not break the division.
        memory("checkout-c", "app", 50),
        limit("checkout-c", "app", 100, "ksm-0"),
        limit("checkout-c", "app", 100, "ksm-1"),
        // Another service stays out of scope.
        memory("payments-a", "app", 99),
        limit("payments-a", "app", 100),
      ],
      { "checkout-a": 0.95, "checkout-b": 0.1, "checkout-c": 0.5 },
    );
  });

  it("reports the most throttled container rather than the pod average", () => {
    expectSamples(
      promql("cpu-throttling"),
      [
        ...cpu("checkout-a", "app", 48, 60),
        ...cpu("checkout-a", "sidecar", 0, 600),
        // No CFS periods at all gives NaN for that container, which must not mask the other.
        ...cpu("checkout-b", "app", 30, 60),
        ...cpu("checkout-b", "idle", 0, 0),
      ],
      { "checkout-a": 0.8, "checkout-b": 0.5 },
    );
  });
});

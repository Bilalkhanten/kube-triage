import { describe, expect, it } from "vitest";
import { createDefaultRegistry, hasKubernetesConfig, kubernetesPlugin } from "../src/index.js";

describe("built-in plugins", () => {
  it("registers kubernetes, prometheus and loki", () => {
    expect(createDefaultRegistry().list().map((p) => p.name)).toEqual(["kubernetes", "prometheus", "loki", "github-deploys"]);
  });

  it("keeps pod log reading off unless KUBE_TRIAGE_POD_LOGS=1", () => {
    const k8s = createDefaultRegistry().list().find((p) => p.name === "kubernetes")!;
    expect(k8s.env).toContain("KUBE_TRIAGE_POD_LOGS");
  });

  it("enables Prometheus and Loki only when their URLs are set", () => {
    const registry = createDefaultRegistry();
    const base = { KUBE_TRIAGE_NO_KUBERNETES: "1" };
    expect(registry.connectorsFromEnv(base)).toEqual([]);
    expect(registry.connectorsFromEnv({ ...base, PROMETHEUS_URL: "http://p" }).map((c) => c.name)).toEqual(["prometheus"]);
    expect(registry.connectorsFromEnv({ ...base, PROMETHEUS_URL: "http://p", LOKI_URL: "http://l" }).map((c) => c.name)).toEqual([
      "prometheus",
      "loki",
    ]);
  });

  it("enables GitHub deployments only when a repository is set, and validates it", () => {
    const registry = createDefaultRegistry();
    const base = { KUBE_TRIAGE_NO_KUBERNETES: "1" };
    expect(registry.connectorsFromEnv({ ...base, GITHUB_DEPLOYS_REPO: "acme/shop" }).map((c) => c.name)).toEqual(["github-deploys"]);
    expect(() => registry.connectorsFromEnv({ ...base, GITHUB_DEPLOYS_REPO: "not a repo" })).toThrow(/Invalid repository/);
  });

  it("can disable a configured plugin", () => {
    const env = { KUBE_TRIAGE_NO_KUBERNETES: "1", PROMETHEUS_URL: "http://p", LOKI_URL: "http://l", KUBE_TRIAGE_DISABLE: "loki" };
    expect(createDefaultRegistry().connectorsFromEnv(env).map((c) => c.name)).toEqual(["prometheus"]);
  });

  it("documents the environment each plugin reads", () => {
    for (const p of createDefaultRegistry().list()) {
      expect(p.env.length).toBeGreaterThan(0);
      expect(p.description).not.toBe("");
    }
  });
});

describe("Kubernetes is only configured when there is somewhere to connect", () => {
  const none = () => false;
  const only = (path: string) => (p: string) => p === path;

  it("is not configured with an empty environment and no kubeconfig file", () => {
    expect(hasKubernetesConfig({}, none)).toBe(false);
    expect(hasKubernetesConfig({ HOME: "/home/someone" }, none)).toBe(false);
  });

  it("is configured by an explicit kubeconfig, the usual file, or running inside a cluster", () => {
    expect(hasKubernetesConfig({ KUBECONFIG: "/x/config" }, none)).toBe(true);
    expect(hasKubernetesConfig({ KUBE_TRIAGE_KUBECONFIG: "/x/config" }, none)).toBe(true);
    expect(hasKubernetesConfig({ KUBERNETES_SERVICE_HOST: "10.0.0.1" }, none)).toBe(true);
    expect(hasKubernetesConfig({ HOME: "/home/me" }, only("/home/me/.kube/config"))).toBe(true);
    expect(hasKubernetesConfig({ USERPROFILE: "C:\\Users\\me" }, () => false)).toBe(false);
  });

  it("makes the plugin skip itself instead of failing with a confusing error", () => {
    // No HOME, no KUBECONFIG, not in a cluster: nothing to connect to.
    expect(kubernetesPlugin.fromEnv({ PATH: "/usr/bin" })).toBeUndefined();
  });

  it("still honours the explicit off switch", () => {
    expect(kubernetesPlugin.fromEnv({ KUBE_TRIAGE_NO_KUBERNETES: "1", KUBECONFIG: "/x/config" })).toBeUndefined();
  });
});

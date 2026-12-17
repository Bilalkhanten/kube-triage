import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * Static checks on the Helm chart and Dockerfiles. They run without Helm or Docker, so a broken
 * or over-permissive chart fails here; CI additionally runs `helm lint` and `docker build`.
 */
const root = fileURLToPath(new URL("..", import.meta.url));
const chartDir = join(root, "helm/kube-triage");
const read = (...p: string[]) => readFileSync(join(...p), "utf8");
const values = parse(read(chartDir, "values.yaml")) as Record<string, any>;
const templates = readdirSync(join(chartDir, "templates")).map((name) => ({ name, text: read(chartDir, "templates", name) }));

function lookup(obj: Record<string, any>, path: string[]): unknown {
  return path.reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);
}

describe("RBAC", () => {
  const helpers = templates.find((t) => t.name === "_helpers.tpl")!.text;
  const block = /{{- define "kube-triage\.readOnlyRules" -}}\n([\s\S]*?)\n{{- end -}}/.exec(helpers);
  // Drop template directives ({{- if ... }}, {{- end }}) so every optional rule is parsed and checked too.
  const plain = (block?.[1] ?? "").split("\n").filter((l) => !l.trim().startsWith("{{")).join("\n");
  const rules = parse(plain) as Array<{ apiGroups: string[]; resources: string[]; verbs: string[] }>;

  it("defines a rule list that parses", () => {
    expect(Array.isArray(rules) && rules.length > 0).toBe(true);
  });

  it("only ever grants get, list and watch", () => {
    for (const rule of rules) {
      expect(rule.verbs.length).toBeGreaterThan(0);
      for (const verb of rule.verbs) expect(["get", "list", "watch"], `verb ${verb}`).toContain(verb);
    }
  });

  it("uses no wildcards and never grants Secrets", () => {
    for (const rule of rules) {
      expect([...rule.apiGroups, ...rule.resources, ...rule.verbs]).not.toContain("*");
      expect(rule.resources).not.toContain("secrets");
      expect(rule.resources).not.toContain("pods/exec");
      expect(rule.resources).not.toContain("pods/portforward");
      expect(rule.resources).not.toContain("pods/attach");
    }
  });

  it("reads claims and autoscalers, nothing more than a read", () => {
    expect(rules.find((r) => r.resources.includes("persistentvolumeclaims"))?.apiGroups).toEqual([""]);
    const hpa = rules.find((r) => r.resources.includes("horizontalpodautoscalers"));
    expect(hpa?.apiGroups).toEqual(["autoscaling"]);
    expect(hpa?.verbs).toEqual(["get", "list", "watch"]);
  });

  it("reads nodes only as get, list and watch on nodes, and nothing else cluster-scoped", () => {
    const node = /{{- define "kube-triage\.nodeRules" -}}\n([\s\S]*?)\n{{- end -}}/.exec(helpers);
    const nodeRules = parse(node?.[1] ?? "") as Array<{ apiGroups: string[]; resources: string[]; verbs: string[] }>;
    expect(nodeRules).toEqual([{ apiGroups: [""], resources: ["nodes"], verbs: ["get", "list", "watch"] }]);
    // Nodes stay out of the namespaced rule list: a Role cannot grant them.
    expect(rules.some((r) => r.resources.includes("nodes"))).toBe(false);
    expect(values["rbac"].nodes).toBe(true);
    const rbac = templates.find((t) => t.name === "rbac.yaml")!.text;
    expect(rbac).toContain('include "kube-triage.nodeRules"');
    expect(rbac.match(/{{- if \.Values\.rbac\.nodes }}/g)?.length).toBe(2);
  });

  it("grants pod logs only as a single read, and only when switched on", () => {
    const logRule = rules.find((r) => r.resources.includes("pods/log"));
    expect(logRule?.verbs).toEqual(["get"]);
    expect(values["rbac"].podLogs).toBe(false);
    expect(helpers).toMatch(/{{- if \.Values\.rbac\.podLogs }}\n- apiGroups: \[""\]\n  resources: \["pods\/log"\]/);
    expect(templates.find((t) => t.name === "api.yaml")!.text).toContain("KUBE_TRIAGE_POD_LOGS");
  });

  it("is the only place permissions are written", () => {
    for (const t of templates.filter((t) => t.name !== "_helpers.tpl")) {
      expect(t.text, t.name).not.toMatch(/^\s*verbs:/m);
    }
  });
});

describe("templates", () => {
  it("only reference values that exist in values.yaml", () => {
    const missing: string[] = [];
    for (const t of templates) {
      for (const m of t.text.matchAll(/\.Values((?:\.[A-Za-z_][A-Za-z0-9_]*)+)/g)) {
        const path = (m[1] as string).slice(1).split(".");
        if (lookup(values, path) === undefined) missing.push(`${t.name}: .Values.${path.join(".")}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("have balanced if/with/range/define blocks", () => {
    for (const t of templates) {
      const opens = [...t.text.matchAll(/{{-?\s*(if|with|range|define|block)\b/g)].length;
      const ends = [...t.text.matchAll(/{{-?\s*end\b/g)].length;
      expect(ends, t.name).toBe(opens);
    }
  });

  it("never create a Secret", () => {
    for (const t of templates) expect(t.text, t.name).not.toMatch(/^kind:\s*Secret\b/m);
  });

  it("give the dashboard no service account token", () => {
    expect(templates.find((t) => t.name === "web.yaml")!.text).toContain("automountServiceAccountToken: false");
  });

  it("probe a health route that does not depend on other services", () => {
    expect(templates.find((t) => t.name === "web.yaml")!.text).toContain("path: /healthz");
    expect(templates.find((t) => t.name === "api.yaml")!.text).toContain("path: /healthz");
  });

  it("require secrets to be supplied by name instead of embedding them", () => {
    const api = templates.find((t) => t.name === "api.yaml")!.text;
    expect(api).toContain("required");
    expect(api).toContain("secretKeyRef");
  });
});

describe("network policy and disruption budget", () => {
  const np = templates.find((t) => t.name === "networkpolicy.yaml")!.text;
  const pdb = templates.find((t) => t.name === "pdb.yaml")!.text;

  it("are off by default, so installing the chart changes no traffic or drain behaviour", () => {
    expect(values["networkPolicy"].enabled).toBe(false);
    expect(values["podDisruptionBudget"].enabled).toBe(false);
    expect(np).toMatch(/^{{- if \.Values\.networkPolicy\.enabled }}/);
    expect(pdb).toMatch(/^{{- if \.Values\.podDisruptionBudget\.enabled }}/);
  });

  it("restrict egress only, for the api and the dashboard", () => {
    expect(np.match(/^kind: NetworkPolicy$/gm)?.length).toBe(2);
    expect(np.match(/policyTypes:\n\s+- Egress\n/g)?.length).toBe(2);
    expect(np).not.toContain("- Ingress");
    expect(np).not.toMatch(/^\s*ingress:/m);
    expect(np).toContain("{{- if .Values.web.enabled }}");
  });

  it("let the api reach DNS, the Kubernetes API, the database and the connectors, and nothing else", () => {
    const api = np.split(/^---$/m)[0] as string;
    expect(api).toContain("port: 53");
    for (const group of ["kubernetesApi", "database", "connectors"]) {
      expect(api, group).toContain(`include "kube-triage.egressRule" .Values.networkPolicy.${group}`);
    }
    // No catch-all egress rule: every rule names ports.
    expect(api).not.toMatch(/egress:\s*\n\s*- {}/);
    expect(api).not.toContain("0.0.0.0/0");
  });

  it("limit the dashboard to DNS and the api port", () => {
    const web = np.split(/^---$/m)[1] as string;
    expect(web).toContain("port: 8080");
    expect(web).toContain("app.kubernetes.io/component: api");
    expect(web).not.toContain("egressRule");
  });

  it("ship sensible defaults for every egress group", () => {
    const n = values["networkPolicy"];
    expect(n.database.ports).toEqual([5432]);
    expect(n.kubernetesApi.ports).toContain(443);
    expect(n.connectors.ports).toEqual(expect.arrayContaining([443, 9090, 3100]));
    expect(n.dns.to[0].namespaceSelector.matchLabels["kubernetes.io/metadata.name"]).toBe("kube-system");
    for (const g of ["kubernetesApi", "database", "connectors"]) {
      for (const port of n[g].ports) expect(Number.isInteger(port) && port > 0 && port < 65536, `${g} ${port}`).toBe(true);
    }
  });

  it("render the egress rule helper as a ports list with optional peers", () => {
    const helpers = templates.find((t) => t.name === "_helpers.tpl")!.text;
    expect(helpers).toContain('define "kube-triage.egressRule"');
    expect(helpers).toContain("protocol: TCP");
    expect(helpers).toContain("{{- with .to }}");
  });

  it("give each workload a budget that selects only its own pods", () => {
    expect(pdb.match(/^kind: PodDisruptionBudget$/gm)?.length).toBe(2);
    expect(pdb).toContain("apiVersion: policy/v1");
    expect(pdb).toContain("app.kubernetes.io/component: api");
    expect(pdb).toContain("app.kubernetes.io/component: web");
    expect(pdb).toContain("{{- if .Values.web.enabled }}");
    expect(values["podDisruptionBudget"]).toMatchObject({ maxUnavailable: 1, minAvailable: "" });
  });
});

describe("default values", () => {
  it("run as non-root with a locked-down container", () => {
    expect(values["podSecurityContext"].runAsNonRoot).toBe(true);
    expect(values["containerSecurityContext"]).toMatchObject({ allowPrivilegeEscalation: false, readOnlyRootFilesystem: true });
    expect(values["containerSecurityContext"].capabilities.drop).toEqual(["ALL"]);
  });

  it("keep services private and contain no secret material", () => {
    expect(values["service"].type).toBe("ClusterIP");
    expect(values["api"].database.existingSecret).toBe("");
    expect(values["api"].apiKeys.existingSecret).toBe("");
    expect(values["web"].apiKey.existingSecret).toBe("");
    expect(JSON.stringify(values)).not.toMatch(/kt_[A-Za-z0-9_-]{20,}|postgres:\/\/[^"]*:[^"@]+@/);
  });

  it("have a CI values file that satisfies every required value", () => {
    const ci = parse(read(chartDir, "ci/lint-values.yaml")) as Record<string, any>;
    expect(ci["api"].database.existingSecret).not.toBe("");
    expect(ci["api"].apiKeys.existingSecret).not.toBe("");
    expect(ci["web"].apiKey.existingSecret).not.toBe("");
  });
});

describe("Dockerfiles", () => {
  for (const name of ["api", "web"]) {
    const text = read(root, "docker", `${name}.Dockerfile`);
    it(`${name} runs as an unprivileged user and pins a version tag`, () => {
      expect(text).toMatch(/^USER node$/m);
      for (const from of text.matchAll(/^FROM (\S+)/gm)) expect(from[1], "base image").toMatch(/:\d/);
      expect(text).not.toMatch(/:latest/);
    });
  }
});

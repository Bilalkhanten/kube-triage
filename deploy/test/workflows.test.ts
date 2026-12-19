import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/** Static checks on every workflow file. The README badge rows depend on these names. */
const root = join(fileURLToPath(new URL("..", import.meta.url)), "..");
const dir = join(root, ".github/workflows");
const files = readdirSync(dir).filter((f) => f.endsWith(".yml"));
const load = (f: string) => parse(readFileSync(join(dir, f), "utf8")) as any;

describe("workflows", () => {
  it("has one workflow per area", () => {
    expect(files.sort()).toEqual(["chart.yml", "ci.yml", "demo.yml", "e2e.yml", "images.yml", "live.yml", "netpol.yml", "release.yml"]);
  });

  for (const f of files) {
    describe(f, () => {
      const w = load(f);
      it("runs on pushes and pull requests with read-only default permissions", () => {
        expect(w.name).toBeTruthy();
        expect(w.on.push.branches).toContain("main");
        expect(w.on).toHaveProperty("pull_request");
        expect(w.permissions).toEqual({ contents: "read" });
      });
      it("pins every action to a commit SHA and does not persist credentials", () => {
        for (const job of Object.values<any>(w.jobs)) {
          for (const s of job.steps.filter((x: any) => x.uses)) {
            expect(s.uses).toMatch(/@[0-9a-f]{40}$/);
            if (s.uses.startsWith("actions/checkout")) expect(s.with?.["persist-credentials"]).toBe(false);
          }
        }
      });
    });
  }

  it("every workflow the README badges link to exists", () => {
    const readme = readFileSync(join(root, "README.md"), "utf8");
    const linked = [...readme.matchAll(/actions\/workflows\/([\w-]+\.yml)/g)].map((m) => m[1]);
    expect(linked.length).toBeGreaterThan(0);
    for (const f of linked) expect(files).toContain(f);
  });
});

describe("netpol enforcement check", () => {
  const sh = readFileSync(join(root, "deploy/netpol/check.sh"), "utf8");
  const kind = parse(readFileSync(join(root, "deploy/netpol/kind-config.yaml"), "utf8")) as any;
  const pods = parse(readFileSync(join(root, "deploy/netpol/targets.yaml"), "utf8").split(/^---$/m).filter((d) => d.includes("name: probe"))[0] ?? "") as any;
  it("runs on a cluster without the default CNI", () => {
    expect(kind.networking.disableDefaultCNI).toBe(true);
  });
  it("pins Calico by version and checksum", () => {
    expect(sh).toMatch(/CALICO_VERSION=v\d+\.\d+\.\d+/);
    expect(sh).toMatch(/CALICO_SHA256=[0-9a-f]{64}/);
    expect(sh).toContain("sha256sum -c");
  });
  it("probes with the labels the chart's API policy selects", () => {
    expect(pods.metadata.labels).toMatchObject({
      "app.kubernetes.io/name": "kube-triage",
      "app.kubernetes.io/instance": "kt",
      "app.kubernetes.io/component": "api",
    });
  });
  it("checks reachability before the policy, then allowed and blocked paths", () => {
    const before = sh.indexOf("before the policy: target:8081");
    const apply = sh.indexOf('apply -f "$tmp/policy.yaml"');
    expect(before).toBeGreaterThan(0);
    expect(apply).toBeGreaterThan(before);
    expect(sh.indexOf("expect blocked", before)).toBeGreaterThan(apply);
    for (const c of ["DNS lookup", "Kubernetes API service", "connector port 9090", "unlisted port 8081", "1.1.1.1:80"]) expect(sh).toContain(c);
    expect(sh).toMatch(/expect blocked "unlisted port 8081/);
  });
  it("only touches its own kind cluster", () => {
    expect(sh).toContain("CLUSTER=kube-triage-netpol");
    for (const line of sh.split("\n").filter((l) => /\bkubectl\b/.test(l) && !l.trimStart().startsWith("#"))) {
      expect(line.trimStart().startsWith("k()") || line.includes('--context "$CTX"')).toBe(true);
    }
  });
});

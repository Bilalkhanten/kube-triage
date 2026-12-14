import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/** Static checks on the release set-up: changesets config, package metadata and the workflow. */
const root = join(fileURLToPath(new URL("..", import.meta.url)), "..");
const json = (p: string) => JSON.parse(readFileSync(join(root, p), "utf8"));
const workflow = parse(readFileSync(join(root, ".github/workflows/release.yml"), "utf8")) as any;
const packages = readdirSync(join(root, "packages")).map((d) => ({ dir: d, pkg: json(`packages/${d}/package.json`) }));
const publishable = packages.filter((p) => !p.pkg.private);

describe("changesets", () => {
  const config = json(".changeset/config.json");
  it("is configured for public, uncommitted-by-tool releases from main", () => {
    expect(config.access).toBe("public");
    expect(config.baseBranch).toBe("main");
    expect(config.commit).toBe(false);
  });
  it("is a root dev dependency and the release steps are documented", () => {
    expect(json("package.json").devDependencies["@changesets/cli"]).toMatch(/^\^\d/);
    expect(existsSync(join(root, "docs/RELEASING.md"))).toBe(true);
  });
});

describe("package metadata", () => {
  it("publishes the six libraries and binaries, and keeps the dashboard private", () => {
    expect(publishable.map((p) => p.pkg.name).sort()).toEqual([
      "@kube-triage/api",
      "@kube-triage/cli",
      "@kube-triage/connectors",
      "@kube-triage/core",
      "@kube-triage/mcp-server",
      "@kube-triage/otel",
    ]);
    expect(packages.find((p) => p.dir === "web")?.pkg.private).toBe(true);
  });
  for (const { dir, pkg } of publishable) {
    it(`${pkg.name} is publishable with provenance and ships only built output`, () => {
      expect(pkg.publishConfig).toEqual({ access: "public", provenance: true });
      expect(pkg.repository).toEqual({
        type: "git",
        url: "git+https://github.com/Bilalkhanten/kube-triage.git",
        directory: `packages/${dir}`,
      });
      expect(pkg.license).toBe("MIT");
      expect(pkg.files).toContain("dist");
      expect(pkg.files.some((f: string) => /src|test/.test(f))).toBe(false);
    });
  }
  for (const { dir, pkg } of publishable) {
    it(`${pkg.name} carries the MIT licence text and a README that names it`, () => {
      const licence = readFileSync(join(root, `packages/${dir}/LICENSE`), "utf8");
      expect(licence).toBe(readFileSync(join(root, "LICENSE"), "utf8"));
      const readme = readFileSync(join(root, `packages/${dir}/README.md`), "utf8");
      expect(readme.split("\n")[0]).toBe(`# ${pkg.name}`);
      expect(readme).toContain("github.com/Bilalkhanten/kube-triage");
    });
  }
  it("packs only built output, the licence and the readme (needs a prior build)", () => {
    for (const { dir, pkg } of publishable) {
      if (!existsSync(join(root, `packages/${dir}/dist`))) continue;
      const out = execFileSync("pnpm", ["pack", "--dry-run", "--json"], { cwd: join(root, `packages/${dir}`), encoding: "utf8" });
      const files: string[] = JSON.parse(out.slice(out.indexOf("{"))).files.map((f: any) => f.path);
      expect(files, pkg.name).toEqual(expect.arrayContaining(["package.json", "LICENSE", "README.md"]));
      const allowed = dir === "api" ? /^(dist\/|migrations\/|package\.json$|README\.md$|LICENSE$)/ : /^(dist\/|package\.json$|README\.md$|LICENSE$)/;
      expect(files.filter((f) => !allowed.test(f)), pkg.name).toEqual([]);
      expect(files.some((f) => /\.test\.js$/.test(f)), pkg.name).toBe(false);
    }
  });
});

describe("release workflow", () => {
  it("dry-runs on every push with no secrets and cannot publish", () => {
    const steps = JSON.stringify(workflow.jobs["dry-run"]);
    expect(steps).toContain("publish --dry-run");
    expect(steps).not.toContain("secrets.");
    expect(workflow.jobs["dry-run"].permissions).toBeUndefined();
  });
  it("publishes only on a manual run from main, behind an environment, with least privilege", () => {
    const job = workflow.jobs.publish;
    expect(job.if).toContain("workflow_dispatch");
    expect(job.if).toContain("refs/heads/main");
    expect(job.if).toContain("inputs.publish");
    expect(job.needs).toBe("dry-run");
    expect(job.environment).toBe("npm-release");
    expect(job.permissions).toEqual({ contents: "read", "id-token": "write" });
    expect(workflow.on.workflow_dispatch.inputs.publish.default).toBe(false);
  });
  it("exposes the npm token to the publish step only, with provenance on", () => {
    const withToken = Object.entries<any>(workflow.jobs).flatMap(([name, j]) =>
      j.steps.filter((s: any) => JSON.stringify(s).includes("secrets.NPM_TOKEN")).map(() => name),
    );
    expect(withToken).toEqual(["publish"]);
    const step = workflow.jobs.publish.steps.find((s: any) => s.run === "pnpm changeset publish");
    expect(step.env.NPM_CONFIG_PROVENANCE).toBe("true");
  });
});

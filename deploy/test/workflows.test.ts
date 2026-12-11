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
    expect(files.sort()).toEqual(["chart.yml", "ci.yml", "demo.yml", "e2e.yml", "images.yml", "live.yml", "release.yml"]);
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

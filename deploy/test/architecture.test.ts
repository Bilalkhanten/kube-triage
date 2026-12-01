import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** Static checks on the architecture docs: the interactive page's data and the README diagrams. */
const root = join(fileURLToPath(new URL("..", import.meta.url)), "..");
const html = readFileSync(join(root, "docs/architecture.html"), "utf8");
const data = (() => {
  const nodes = html.match(/const NODES = (\{[\s\S]*?\n\});/)![1]!;
  const edges = html.match(/const EDGES = (\[[\s\S]*?\n\]);/)![1]!;
  return new Function(`return { NODES: ${nodes}, EDGES: ${edges} }`)() as {
    NODES: Record<string, { t: string; does: string[]; touch: string[]; proof: string[] }>;
    EDGES: [string, string, number[][]][];
  };
})();

describe("docs/architecture.html", () => {
  it("every edge connects two defined nodes", () => {
    for (const [a, b] of data.EDGES) {
      expect(data.NODES, a).toHaveProperty(a);
      expect(data.NODES, b).toHaveProperty(b);
    }
  });
  it("every node says what it does, what it may touch and what verifies it", () => {
    for (const [id, n] of Object.entries(data.NODES)) {
      for (const k of ["does", "touch", "proof"] as const) expect(n[k].length, `${id}.${k}`).toBeGreaterThan(0);
    }
  });
  it("loads no external scripts or styles", () => {
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+href=/i);
  });
});

describe("README diagrams", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  it("has the flowchart and the sequence diagram, and links the interactive page", () => {
    expect(readme).toContain("```mermaid\nflowchart LR");
    expect(readme).toContain("```mermaid\nsequenceDiagram");
    expect(readme).toContain("docs/architecture.html");
  });
});

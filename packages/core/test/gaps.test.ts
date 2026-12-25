import { describe, expect, it } from "vitest";
import { TimelineSchema, emptyTimelineMessage, investigate, isIncomplete, type Connector } from "../src/index.js";

const scope = { namespace: "shop", from: "2026-01-01T10:00:00Z", to: "2026-01-01T11:00:00Z" };
const failed = { source: "kubernetes", kind: "failed" as const, message: "x" };
const limitation = { source: "kubernetes", kind: "limitation" as const, message: "y" };

describe("evidence gaps", () => {
  it("attributes gaps to the reporting connector, redacted and capped, and keeps them in the schema", async () => {
    const connector: Connector = {
      name: "plugin",
      collect: async (_scope, options) => {
        options?.reportGap?.({ kind: "failed", message: `token=abc123secret ${"z".repeat(1000)}` });
        return [];
      },
    };
    const timeline = await investigate(scope, [connector]);
    expect(timeline.gaps?.[0]).toMatchObject({ source: "plugin", kind: "failed" });
    expect(timeline.gaps?.[0]?.message).not.toContain("abc123secret");
    expect(timeline.gaps?.[0]?.message.length).toBeLessThanOrEqual(301);
    expect(TimelineSchema.parse(timeline).gaps).toEqual(timeline.gaps);
  });

  it("does not let an empty timeline read as healthy when a check failed", () => {
    expect(isIncomplete({ errors: [], gaps: [failed] })).toBe(true);
    expect(emptyTimelineMessage({ errors: [], gaps: [failed] })).toMatch(/does not mean nothing is wrong/);
  });

  it("qualifies, without alarm, what an empty timeline means under a limitation", () => {
    expect(isIncomplete({ errors: [], gaps: [limitation] })).toBe(false);
    expect(emptyTimelineMessage({ errors: [], gaps: [limitation] })).toBe("No evidence of a problem was found in what could be checked (see below).");
  });
});

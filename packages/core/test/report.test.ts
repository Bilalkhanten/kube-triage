import { describe, expect, it } from "vitest";
import { emptyTimelineMessage } from "../src/index.js";

describe("emptyTimelineMessage", () => {
  it("reports no problem only when every source was readable", () => {
    expect(emptyTimelineMessage({ errors: [] })).toBe("No evidence of a problem was found in this window.");
  });

  it("refuses to claim that when a source failed", () => {
    const msg = emptyTimelineMessage({ errors: [{ source: "kubernetes", message: "x" }] });
    expect(msg).not.toMatch(/No evidence of a problem/);
    expect(msg).toMatch(/does not mean nothing is wrong/);
  });
});

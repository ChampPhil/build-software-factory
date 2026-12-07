import { describe, it, expect } from "vitest";
import { capturedSince, scheduledBody } from "../src/commands/schedule-hardening.js";

const run = (id: string, at: string[]) => ({ id, human_corrections: at.map((a, i) => ({ at: a, by: "p", kind: "review_comment", text: `fix ${i}` })) });

describe("scheduled hardening reads what was captured since its last run (FEEDBACK_V3 cause 2)", () => {
  it("returns only statements newer than the last run, oldest first, across runs", () => {
    const runs = [run("r1", ["2026-12-02T10:00:00Z", "2026-12-04T10:00:00Z"]), run("r2", ["2026-12-03T10:00:00Z"])];
    expect(capturedSince(runs, "2026-12-02T10:00:00Z").map((c) => c.at)).toEqual(["2026-12-03T10:00:00Z", "2026-12-04T10:00:00Z"]);
    expect(capturedSince(runs, null)).toHaveLength(3);
    expect(capturedSince([], null)).toEqual([]);
  });
  it("writes one body for the whole batch, redacted, with where each came from", () => {
    const body = scheduledBody(capturedSince([run("r1", ["2026-12-02T10:00:00Z"])], null));
    expect(body).toMatch(/^1 statement from people/);
    expect(body).toContain("(run r1)");
  });
});

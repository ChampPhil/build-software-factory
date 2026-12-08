import { TALK_LIMIT_USD } from "@bsf/shared";
import { describe, it, expect } from "vitest";
import { reportOfRun } from "../lib/evidence";
import { presence, talkLimit } from "../lib/talk";
import { stepName, usd } from "../lib/view";

describe("a finished run", () => {
  const run = { steps: [{ role: "builder" }], started_at: "2026-12-05T10:00:00Z", ended_at: "2026-12-05T10:20:00Z" } as never;
  const report = (at: string) => ({ role: "builder", attempt: 1, media_prefix: "", report: {}, stored_at: at });

  it("shows only the proof its own steps made", () => {
    expect(reportOfRun(run, "builder", report("2026-12-05T10:10:00Z"))).toBe(true);
    expect(reportOfRun(run, "builder", report("2026-12-05T11:10:00Z"))).toBe(false);
    expect(reportOfRun(run, "verifier", report("2026-12-05T10:10:00Z"))).toBe(false);
  });

  it("names every role in words, and never calls spent money nothing", () => {
    for (const role of ["reproduce", "briefer", "verifier", "spec"]) expect(stepName(role)).not.toBe(role);
    expect(usd(0.0033)).toBe("under $0.01");
    expect(usd(0)).toBe("$0.00");
    expect(talkLimit("limits:\n  retry_cap: 3\n")).toBe(TALK_LIMIT_USD);
  });

  it("does not offer to wake a closed request's conversation", () => {
    expect(presence({ items: [], transcript: { state: "parked" }, listening: false, closed: true }).tone).toBe("done");
  });
});

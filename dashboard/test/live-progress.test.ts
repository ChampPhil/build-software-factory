import { describe, expect, it } from "vitest";
import { freshness, parseLivePayload, spentSoFar } from "../lib/live-progress";
import { demoFetch, DEMO_LIVE_CHECK, DEMO_REPO } from "../lib/demo";
import { changes } from "../lib/notify";
import { heldFromBudget } from "../lib/spend";

describe("the live feed", () => {
  const payload = {
    schema: "live-progress/1", role: "builder", started_at: "2026-12-04T10:00:00Z", heartbeat_at: "2026-12-04T10:06:00Z",
    spent_usd: 0.84, cap_usd: 2.5, finished: null,
    lines: [{ at: "2026-12-04T10:05:00Z", kind: "tool", tool: "Bash", text: "Run the tests" }, { at: "x", kind: "say" }],
  };

  it("reads the machine block out of a check summary, whatever surrounds it", () => {
    const p = parseLivePayload(`# Builder\n\nsome markdown\n<!-- bsf:live ${JSON.stringify(payload)} -->\n| table |`);
    expect(p?.role).toBe("builder");
    expect(p?.spentUsd).toBe(0.84);
    expect(p?.capUsd).toBe(2.5);
    expect(p?.lines).toHaveLength(1);
  });

  it("ignores a summary with no block, a broken block, or another schema", () => {
    expect(parseLivePayload("just words")).toBeNull();
    expect(parseLivePayload("<!-- bsf:live {not json -->")).toBeNull();
    expect(parseLivePayload(`<!-- bsf:live ${JSON.stringify({ ...payload, schema: "other/1" })} -->`)).toBeNull();
    expect(parseLivePayload(null)).toBeNull();
  });

  it("says fresh, quiet after three minutes, and may-have-stalled after ten", () => {
    const at = Date.parse("2026-12-04T10:00:00Z");
    expect(freshness("2026-12-04T10:00:00Z", at + 60_000)).toBe("fresh");
    expect(freshness("2026-12-04T10:00:00Z", at + 4 * 60_000)).toBe("quiet");
    expect(freshness("2026-12-04T10:00:00Z", at + 11 * 60_000)).toBe("stalled");
  });

  it("moves in the demo: a later look has more lines and more spend", async () => {
    let t = Date.parse("2026-12-04T10:00:01Z");
    const f = demoFetch(() => t);
    const look = async () => {
      const r = await f(`https://api.github.com/repos/${DEMO_REPO}/check-runs/${DEMO_LIVE_CHECK}`);
      const c = (await r.json()) as { output: { summary: string } };
      return parseLivePayload(c.output.summary)!;
    };
    const first = await look();
    t += 12_000;
    const second = await look();
    expect(second.lines.length).toBeGreaterThan(first.lines.length);
    expect(second.spentUsd!).toBeGreaterThan(first.spentUsd!);
  });
});

describe("telling the person", () => {
  it("notifies a new need and a run that finished, and nothing else", () => {
    const title = (id: string) => id;
    expect(changes({ needs: [], running: ["a"] }, { needs: ["q"], running: ["a"] }, title)).toEqual(["Needs you: q"]);
    expect(changes({ needs: [], running: ["a"] }, { needs: [], running: [] }, title)).toEqual(["Finished running: a"]);
    expect(changes({ needs: ["q"], running: ["a"] }, { needs: ["q"], running: ["a"] }, title)).toEqual([]);
  });
});

describe("held spend", () => {
  it("adds the agent and detection ceilings of every running step", () => {
    expect(heldFromBudget({ inflight: [{ agent_ceiling_usd: 2.5, detection_ceiling_usd: 0.25 }, { agent_ceiling_usd: 1 }] })).toEqual({ usd: 3.75, steps: 2 });
    expect(heldFromBudget(null)).toEqual({ usd: 0, steps: 0 });
    expect(heldFromBudget({ inflight: "nonsense" as never })).toEqual({ usd: 0, steps: 0 });
  });
});

describe("a result line", () => {
  it("is a failure when something failed, and a tick otherwise", async () => {
    const { bad } = await import("../lib/live-progress");
    const r = (text: string) => bad({ at: "", kind: "result", text });
    expect(r("tests: 1 failed, 41 passed")).toBe(true);
    expect(r("tests: 0 failed, 42 passed")).toBe(false);
    expect(r("tests: 42 passed")).toBe(false);
    expect(r("exit 2")).toBe(true);
    expect(r("build failed")).toBe(true);
  });
});

describe("what a run has spent so far", () => {
  const p = (spentUsd: number | null, finished: "success" | "neutral" | null) =>
    ({ role: "builder", title: null, startedAt: "t", heartbeatAt: "t", spentUsd, capUsd: 4, finished, lines: [], url: null }) as const;
  it("adds the running step's live spend to what has settled (harness #54)", () => {
    expect(spentSoFar(0, p(0.21, null))).toBeCloseTo(0.21);
    expect(spentSoFar(1.12, p(0.3, null))).toBeCloseTo(1.42);
    expect(spentSoFar(undefined, p(0.21, null))).toBeCloseTo(0.21);
  });
  it("leaves a finished step to its settle, so it is never counted twice", () => {
    expect(spentSoFar(0.21, p(0.21, "success"))).toBeCloseTo(0.21);
  });
  it("is the settled figure when there is no feed", () => {
    expect(spentSoFar(0.5, null)).toBe(0.5);
    expect(spentSoFar(undefined, null)).toBeNull();
  });
});

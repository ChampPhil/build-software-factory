import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKOFF_MS, createPoller, nextDelay, type PollOutcome } from "../lib/poller";

/** A stand-in for GitHub that counts how often a record is asked for. */
function fakeClient(answers: (call: number) => unknown) {
  let calls = 0;
  return {
    get calls() { return calls; },
    async read(): Promise<unknown> { calls += 1; return answers(calls); },
  };
}
const outcomeOf = (data: unknown): PollOutcome => (data === null ? "missing" : "found");

describe("nextDelay", () => {
  it("keeps the normal pace while the record is there", () => {
    expect(nextDelay(1_500, 0)).toBe(1_500);
  });
  it("steps 3s, 10s, 30s, then a minute, and never speeds up past the normal pace", () => {
    expect([1, 2, 3, 4, 9].map((m) => nextDelay(1_500, m))).toEqual([3_000, 10_000, 30_000, 60_000, 60_000]);
    expect(nextDelay(120_000, 3)).toBe(120_000);
    expect(BACKOFF_MS).toEqual([3_000, 10_000, 30_000, 60_000]);
  });
});

describe("createPoller", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("a record that is gone is asked for less and less often", async () => {
    const gone = fakeClient(() => null);
    const p = createPoller(async () => outcomeOf(await gone.read()), 1_500);
    p.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(gone.calls).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(gone.calls).toBe(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(gone.calls).toBe(3);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(gone.calls).toBe(4);
    // Five minutes more is at most five more calls, not two hundred.
    await vi.advanceTimersByTimeAsync(300_000);
    expect(gone.calls).toBeLessThanOrEqual(9);
    p.stop();
  });

  it("the normal pace comes back as soon as the record appears", async () => {
    const c = fakeClient((n) => (n <= 2 ? null : { ok: true }));
    const p = createPoller(async () => outcomeOf(await c.read()), 1_500);
    p.start();
    await vi.advanceTimersByTimeAsync(0 + 3_000 + 10_000);
    expect(c.calls).toBe(3);
    await vi.advanceTimersByTimeAsync(1_500 * 4);
    expect(c.calls).toBe(7);
    p.stop();
  });

  it("a finished record is never asked for again", async () => {
    const c = fakeClient(() => ({ closed: true }));
    const p = createPoller(async () => { await c.read(); return "finished"; }, 1_500);
    p.start();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(c.calls).toBe(1);
  });

  it("stop ends the asking, and a failed look counts as nothing found", async () => {
    let calls = 0;
    const p = createPoller(async () => { calls += 1; throw new Error("rate limited"); }, 1_000);
    p.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls).toBe(2);
    p.stop();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(calls).toBe(2);
  });

  it("never runs two looks at once", async () => {
    let inFlight = 0; let worst = 0;
    const p = createPoller(async () => {
      inFlight += 1; worst = Math.max(worst, inFlight);
      await new Promise((r) => setTimeout(r, 5_000));
      inFlight -= 1; return "found";
    }, 1_000);
    p.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(worst).toBe(1);
    p.stop();
  });
});

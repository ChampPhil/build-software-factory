import { describe, expect, it } from "vitest";
import { remadeRecord, restoreDropped } from "../src/commands/talk-agent.js";
import type { Brainstorm } from "../src/commands/brainstorm.js";

const turn = (at: string, comment: number) => ({ at, who: "factory" as const, text: `t${comment}`, comment });
const summary = (version: number) => ({ version, at: "2026-12-05T20:00:00Z", build: "b", goal: "g", decisions: [], left_out: [], comment: version });
const doc = (turns: ReturnType<typeof turn>[], summaries: number) =>
  ({ schema: "brainstorm/1", work_item: "wi", turns, open: [], summaries: Array.from({ length: summaries }, (_, i) => summary(i + 1)) }) as unknown as Brainstorm;

describe("a transcript read while a write is dropped", () => {
  it("keeps the summary and turn this job already wrote, in order", () => {
    const read = doc([turn("2026-12-05T20:00:00Z", 1), turn("2026-12-05T20:02:00Z", 3)], 0);
    const known = doc([turn("2026-12-05T20:00:00Z", 1), turn("2026-12-05T20:01:00Z", 2)], 1);
    const got = restoreDropped(read, known);
    expect(got.turns.map((t) => t.comment)).toEqual([1, 2, 3]);
    expect(got.summaries?.length).toBe(1);
  });

  it("leaves a complete read alone", () => {
    const read = doc([turn("2026-12-05T20:00:00Z", 1)], 1);
    expect(restoreDropped(read, doc([turn("2026-12-05T20:00:00Z", 1)], 1))).toBe(read);
    expect(restoreDropped(read, null)).toBe(read);
  });
});

describe("a conversation write made again", () => {
  it("restores what is missing and leaves an agreed record, or another job's, in its state", () => {
    const mine = { ...doc([turn("2026-12-05T20:00:00Z", 1)], 1), state: "waiting", holder: "1", heartbeat_at: "2026-12-05T20:00:00Z" } as Brainstorm;
    const agreed = { ...doc([], 2), state: "agreed", agreed: { version: 2, by: "p", at: "2026-12-05T20:05:00Z" } } as unknown as Brainstorm;
    const got = remadeRecord(agreed, mine, "1")!;
    expect(got.state).toBe("agreed");
    expect(got.holder).toBeUndefined();
    expect(got.summaries?.map((s) => s.version)).toEqual([1, 2]);
    const theirs = { ...doc([turn("2026-12-05T20:00:00Z", 1)], 1), state: "writing", holder: "2" } as Brainstorm;
    expect(remadeRecord(theirs, mine, "1")).toBeNull();
    const released = { ...doc([turn("2026-12-05T20:00:00Z", 1)], 1), state: "parked" } as Brainstorm;
    const lost = { ...released, state: "writing", holder: "1" } as Brainstorm;
    expect(remadeRecord(lost, released, "1")).toMatchObject({ state: "parked" });
    expect(remadeRecord(released, released, "1")).toBeNull();
  });
});

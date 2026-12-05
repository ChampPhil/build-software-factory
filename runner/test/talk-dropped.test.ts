import { describe, expect, it } from "vitest";
import { restoreDropped } from "../src/commands/talk-agent.js";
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

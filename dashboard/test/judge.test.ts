import { describe, it, expect } from "vitest";
import { draftWords, elapsed, judgeJob, judgeView, nextAfterNo, readEveryMs, SILENT_MS, type JudgeRecord } from "../lib/judge";

const T0 = Date.parse("2026-01-01T10:00:00Z");
const rec = (over: Partial<JudgeRecord> = {}): JudgeRecord => ({
  schema: "judge-progress/1", work_item: "wi-1", commit: "abc", attempt: 1, state: "asking",
  started_at: "2026-01-01T10:00:00Z", updated_at: "2026-01-01T10:00:20Z", ended_at: null, surfaces: [], ...over,
});
const surface = (name: string, state: "waiting" | "accepted" | "refused", problems: { what: string }[] = []) => ({ name, kind: "web page", shown: ["a.png"], state, problems });

describe("the judge's job among a commit's checks", () => {
  it("reads the newest check named acceptance, alone or after its workflow", () => {
    expect(judgeJob([])).toBe("none");
    expect(judgeJob([{ id: 1, name: "gates / acceptance", status: "queued" }])).toBe("queued");
    expect(judgeJob([{ id: 1, name: "acceptance", status: "completed" }, { id: 2, name: "acceptance", status: "in_progress" }])).toBe("running");
    expect(judgeJob([{ id: 1, name: "gates / acceptance-check", status: "in_progress" }])).toBe("none");
  });
});

describe("when the page reads the judge's record again", () => {
  it("reads at once, quickly while the job runs, and never once the answer for this commit is in", () => {
    expect(readEveryMs(undefined, "abc", "none", false)).toBe(5_000);
    expect(readEveryMs(rec(), "abc", "running", true)).toBe(5_000);
    expect(readEveryMs(rec({ state: "done" }), "abc", "done", false)).toBeNull();
    expect(readEveryMs(rec({ state: "done" }), "abc", "running", true)).toBeNull();
  });
  it("is slow while other checks run, and stops when the job is over and no record came", () => {
    expect(readEveryMs(null, "abc", "none", true)).toBe(30_000);
    expect(readEveryMs(null, "abc", "done", false)).toBeNull();
    expect(readEveryMs(null, "abc", "none", false)).toBeNull();
  });
  it("keeps reading a record that says running after its job ended, for the write that is on its way", () => {
    expect(readEveryMs(rec(), "abc", "done", false)).toBe(5_000);
  });
  it("does not stop for the final record of an older commit", () => {
    expect(readEveryMs(rec({ state: "done", commit: "old" }), "new", "running", true)).toBe(5_000);
  });
});

describe("what the page says about the judge", () => {
  it("says nothing when it never ran for this commit", () => {
    expect(judgeView(null, "abc", "none", T0).kind).toBe("hidden");
    expect(judgeView(rec({ commit: "old", state: "done" }), "abc", "none", T0).kind).toBe("hidden");
  });
  it("says it is queued, with no made up progress", () => {
    const v = judgeView(null, "abc", "queued", T0);
    expect(v.kind).toBe("queued");
  });
  it("shows how long it has run and what it will look at, and claims no answer yet", () => {
    const v = judgeView(rec({ surfaces: [surface("The home page", "waiting"), surface("The export", "waiting")] }), "abc", "running", T0 + 83_000);
    expect(v.kind).toBe("working");
    if (v.kind !== "working") return;
    expect(v.headline).toContain("1 min 23 s");
    expect(v.lines.join(" ")).toContain("looking at 2 things");
    expect(v.surfaces.every((s) => s.state === "waiting")).toBe(true);
  });
  it("says it is asking again after an answer that could not be used", () => {
    const v = judgeView(rec({ call: { n: 2, of: 3 }, surfaces: [surface("A", "waiting")] }), "abc", "running", T0 + 5_000);
    expect(v.kind === "working" && v.lines.join(" ")).toContain("try 2 of 3");
  });
  it("calls a running record that went silent after its job ended a stop, not progress", () => {
    const v = judgeView(rec(), "abc", "done", T0 + SILENT_MS + 60_000);
    expect(v.kind).toBe("stalled");
  });
  it("names the judge when it says no, and counts the problems", () => {
    const v = judgeView(rec({ state: "done", surfaces: [surface("The page", "refused", [{ what: "It is cut off." }, { what: "It is empty." }]), surface("The export", "accepted")] }), "abc", "done", T0);
    expect(v.kind).toBe("no");
    if (v.kind !== "no") return;
    expect(v.headline).toBe("The acceptance judge said no.");
    expect(v.lines.join(" ")).toContain("2 problems");
    expect(v.headline).not.toMatch(/verifier/i);
  });
  it("says yes when every surface is accepted", () => {
    expect(judgeView(rec({ state: "done", surfaces: [surface("A", "accepted")] }), "abc", "done", T0).kind).toBe("yes");
  });
  it("says the judge could not run, as the factory's fault and not the change's", () => {
    const v = judgeView(rec({ state: "fault", note: "the factory broke: no key" }), "abc", "done", T0);
    expect(v.kind).toBe("broke");
    expect(v.kind === "broke" && v.lines.join(" ")).toContain("not the change's");
  });
  it("says why a skipped judge had nothing to look at, without the factory's own wording", () => {
    const v = judgeView(rec({ state: "skipped", note: "Nothing here was looked at: this change touches no surface that a person sees or reads." }), "abc", "done", T0);
    expect(v.kind === "skipped" && v.lines[0]).toBe("this change touches no surface that a person sees or reads.");
  });
  it("formats a run time", () => {
    expect(elapsed("2026-01-01T10:00:00Z", T0 + 9_000)).toBe("9 s");
    expect(elapsed("2026-01-01T10:00:00Z", T0 + 125_000)).toBe("2 min 05 s");
  });
});

describe("what happens next, from what the factory recorded", () => {
  const retry = { state: "retry", for: "The builder is fixing what was found. This is attempt 2 of 3.", ends_when: "The builder pushes a new version.", since: "x", acting: true as const };
  const parked = { state: "wait_sandbox", for: "A repair to the sandbox.", ends_when: "The repair is merged.", since: "x" };
  it("uses the factory's own words, one way when it is acting and another when it waits", () => {
    expect(nextAfterNo(retry, "running")).toBe(retry.for);
    expect(nextAfterNo(parked, "in_review")).toBe("A repair to the sandbox. The repair is merged.");
  });
  it("says so when nothing was recorded, rather than going quiet", () => {
    expect(nextAfterNo(null, "in_review")).toMatch(/has not said yet/);
    expect(nextAfterNo(null, "running")).toMatch(/builder is working/);
  });
  it("gives the draft bar a reason in every case", () => {
    expect(draftWords(parked, "in_review")).toContain("A repair to the sandbox");
    expect(draftWords(retry, "running")).toBe(retry.for);
    expect(draftWords(null, "running")).toMatch(/working on this change/);
    expect(draftWords(null, "in_review")).toMatch(/not recorded what it waits for/);
  });
});

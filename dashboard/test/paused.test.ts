import { describe, expect, it } from "vitest";
import { GROWING_GAPS_HOURS, pausedDueAt, type PausedInfo, type WorkItemDoc } from "@bsf/shared";
import { isPausedItem, suggestsGuardrail, pausedLines, pausedSentenceOf, pausedShort, pausedWhen, viewStatus } from "../lib/paused";
import { ledgerFromState } from "../lib/from-state";
import { requestsFrom, outcomeName, outcomeTone, statusName, toneOf, OPEN_STATUSES } from "../lib/view";
import { visibleRuns } from "../lib/run-list";
import { board } from "../lib/metrics";

const now = new Date("2026-12-17T10:00:00Z");
const info = (over: Partial<PausedInfo> = {}): PausedInfo => ({
  until: "2026-12-17T15:01:00Z",
  reason_plain: "Claude's usage limit was reached. The factory carries on by itself when it resets (around 3:01 pm UTC).",
  hits: 1, first_hit_at: "2026-12-17T09:40:00Z", ...over,
});
const at = (paused: PausedInfo, updated_at = "2026-12-17T09:40:00Z") => ({ paused, updated_at });

describe("what a paused request says, in the person's own time", () => {
  it("takes the UTC clock off the runner's sentence, so the time is said once, in local time", () => {
    expect(pausedSentenceOf(info())).toBe("Claude's usage limit was reached. The factory carries on by itself when it resets.");
    expect(pausedSentenceOf(info({ reason_plain: "Codex's usage limit was reached. The factory carries on by itself when it resets (tomorrow around 9 am UTC)." }))).toBe("Codex's usage limit was reached. The factory carries on by itself when it resets.");
    const nothing = "Claude's usage limit was reached. The factory carries on by itself and tries again every few hours.";
    expect(pausedSentenceOf(info({ until: null, reason_plain: nothing }))).toBe(nothing);
  });

  it("says 'continues around 3 pm' in the zone it is read in", () => {
    expect(pausedWhen(at(info({ until: "2026-12-17T15:00:00Z" })), now, "UTC")).toBe("continues around 3 pm");
    expect(pausedWhen(at(info({ until: "2026-12-17T15:00:00Z" })), now, "America/New_York")).toBe("continues around 10 am");
    expect(pausedWhen(at(info()), now, "UTC")).toBe("continues around 3:01 pm");
  });

  it("names tomorrow and further days, and says 'any moment' when it is due", () => {
    expect(pausedWhen(at(info({ until: "2026-12-18T08:30:00Z" })), now, "UTC")).toBe("continues tomorrow around 8:30 am");
    expect(pausedWhen(at(info({ until: "2026-12-20T08:00:00Z" })), now, "UTC")).toBe("continues Sun Dec 20 around 8 am");
    expect(pausedWhen(at(info({ until: "2026-12-17T09:59:30Z" })), now, "UTC")).toBe("continues any moment now");
  });

  it("says 'tries again in about N hours' when there is no time, by the same growing gaps the runner uses", () => {
    const one = at(info({ until: null, hits: 1 }), "2026-12-17T09:30:00Z");
    expect(pausedWhen(one, now, "UTC")).toBe("tries again within the hour");
    const two = at(info({ until: null, hits: 3 }), "2026-12-17T09:30:00Z");
    expect(pausedDueAt(two)).toBe(Date.parse("2026-12-17T09:30:00Z") + 4 * 3600_000);
    expect(pausedWhen(two, now, "UTC")).toBe("tries again in about 4 hours");
    expect(GROWING_GAPS_HOURS).toEqual([1, 2, 4, 8]);
  });

  it("gives a short line for a list and the two lines for a card", () => {
    expect(pausedShort(at(info({ until: "2026-12-17T15:00:00Z" })), now, "UTC")).toBe("Paused, continues around 3 pm");
    expect(pausedLines(at(info({ until: "2026-12-17T15:00:00Z" })), now, "UTC")).toEqual({ sentence: "Claude's usage limit was reached. The factory carries on by itself when it resets.", when: "continues around 3 pm" });
  });
});

describe("a paused request is its own state, not a queued, blocked or failed one", () => {
  const doc = (over: Partial<WorkItemDoc>): WorkItemDoc => ({
    schema: "work-item/2", id: "wi-1", pipeline: "product_work", status: "queued", title: "T", issue: null, pr: 4, branch: "b", spec_markdown: "", spec_version: 1,
    agreed_at: null, attempts: 1, spent_usd: 0, blocked_reason: null, waiting: null, created_at: now.toISOString(), updated_at: now.toISOString(), ...over,
  });

  it("is told by `queued` plus `paused`, and by nothing else", () => {
    expect(isPausedItem(doc({ paused: info() }))).toBe(true);
    expect(isPausedItem(doc({}))).toBe(false);
    expect(isPausedItem(doc({ status: "running", paused: info() }))).toBe(false);
    expect(viewStatus(doc({ paused: info() }))).toBe("paused");
    expect(viewStatus(doc({}))).toBe("queued");
  });

  it("carries the pause from the factory's records into the ledger and the request rows", () => {
    const state = { schema: "state/1", updated_at: now.toISOString(), recent_chats: [], open_items: [doc({ paused: info() })], recent_runs: [], merge_queue: [], warm_chat: null, metrics: { runs_30d: 0, merged_30d: 0, merged_without_edits_30d: 0, total_cost_usd_30d: 0, avg_duration_sec_30d: 0 } } as never;
    const ledger = ledgerFromState(state)!;
    expect(ledger.open[0]).toMatchObject({ status: "paused", paused: { hits: 1 } });
    const [row] = requestsFrom(ledger, {});
    expect(row).toMatchObject({ status: "paused", open: true });
    expect(row?.pause?.paused.reason_plain).toContain("usage limit");
  });

  it("is named Paused, calm (never the stop or busy tone) and still open", () => {
    expect(statusName("paused")).toBe("Paused");
    expect(toneOf("paused")).toBe("calm");
    expect(toneOf("resuming")).toBe("busy");
    expect(statusName("resuming")).toBe("Resuming…");
    expect(OPEN_STATUSES).toContain("paused");
    expect(outcomeName("paused")).toBe("Paused");
    expect(outcomeTone("paused")).toBe("calm");
  });

  it("is listed as a paused run, not an opened pull request, when it has no run record", () => {
    const rows = visibleRuns({ live: [], files: [], open: [{ work_item: "wi-1", pipeline: "product_work", status: "paused", pr: 4, updated_at: "2026-12-17T09:40:00Z" }] });
    expect(rows.map((r) => [r.work_item, r.outcome, r.source])).toEqual([["wi-1", "paused", "ledger"]]);
  });

  it("sits at the queue station of the board, never at Build", () => {
    const cards = board({ schema: "x", updated_at: "", merge_queue: [], recent: [], open: [{ work_item: "wi-1", pipeline: "product_work", status: "paused" }] }, []);
    expect(cards[0]?.station).toBe("Queued");
  });
});

describe("what a paused request never says", () => {
  it("does not suggest a guardrail while paused, nor for a result that did not pass", () => {
    expect(suggestsGuardrail("passed", false)).toBe(true);
    expect(suggestsGuardrail("passed", true)).toBe(false);
    expect(suggestsGuardrail("escalated", false)).toBe(false);
    expect(suggestsGuardrail("blocked", false)).toBe(false);
  });
});

describe("the demo's paused requests are what the runner writes", () => {
  it("has one with a reset time and one without, each queued with its pause, branch and draft pull request", async () => {
    const { sampleFactory } = await import("../lib/demo");
    const sample = sampleFactory(Date.parse("2026-12-17T10:00:00Z"));
    const state = sample.data["state.json"] as { open_items: WorkItemDoc[] };
    const paused = state.open_items.filter((i) => isPausedItem(i));
    expect(paused.map((i) => i.paused?.until === null)).toEqual([false, true]);
    for (const i of paused) {
      expect(i).toMatchObject({ status: "queued", blocked_reason: null, dispatch_mode: "standard" });
      expect(i.waiting).toBe(i.paused?.reason_plain);
      expect(i.branch).toBe(`factory/${i.id}`);
      expect(sample.pulls.some((p) => p["number"] === i.pr && p["draft"] === true)).toBe(true);
    }
    expect(paused[0]?.paused?.reason_plain).toMatch(/usage limit was reached.*resets \((around|tomorrow around) .* UTC\)\.$/);
  });
});

import { describe, expect, it } from "vitest";
import type { StateDoc, WorkItemDoc } from "@bsf/shared";
import { ledgerFromState } from "../lib/from-state";
import { blockedNeedingCount, needingRows, needsYouCount, requestRows, signalsForRows } from "../lib/request-rows";
import { REQUEST_FILTERS, needsFrom } from "../lib/view";

const item = (over: Partial<WorkItemDoc>): WorkItemDoc => ({
  schema: "work-item/2", id: "wi-1", pipeline: "product_work", status: "running", title: "T", issue: null, pr: null, branch: null,
  spec_markdown: "spec", spec_version: 1, agreed_at: null, attempts: 1, spent_usd: 0, blocked_reason: null, waiting: null,
  created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...over,
});
const stateOf = (open_items: WorkItemDoc[]): StateDoc => ({
  schema: "state/1", updated_at: "2026-06-10T11:59:00Z", recent_chats: [], open_items, recent_runs: [], merge_queue: [], warm_chat: null,
  metrics: { runs_30d: 0, merged_30d: 0, merged_without_edits_30d: 0, total_cost_usd_30d: 0, avg_duration_sec_30d: 0 },
});

/** Works the nav number and the page's tabs out the way the shell and the page do. */
function both(state: StateDoc, acted: (id: string) => boolean = () => false) {
  const ledger = ledgerFromState(state);
  const needs = needsFrom({ ledger, pulls: [], issues: [], proposed: [], live: { active: [], stalled: [] } });
  const rows = requestRows({ ledger, docs: {}, issues: [], pending: [], state });
  const signals = signalsForRows(needs, [], rows, acted);
  const tab = REQUEST_FILTERS.find((f) => f.id === "needs")!;
  return { rows, badge: needsYouCount(rows, signals), tabCount: rows.filter((r) => tab.fits(r, signals)).length, signals };
}

describe("the number on the Requests link is the page's Needs you count", () => {
  it("counts a blocked request and a request with a pull request once each, and nothing that is just going", () => {
    const { badge, tabCount, rows } = both(stateOf([
      item({ id: "a", status: "blocked", blocked_reason: "stuck" }),
      item({ id: "b", status: "pr_open", pr: 4 }),
      item({ id: "c", status: "running" }),
      item({ id: "d", status: "queued" }),
      item({ id: "e", status: "paused" as never }),
    ]));
    expect(rows).toHaveLength(5);
    expect(badge).toBe(2);
    expect(tabCount).toBe(2);
  });

  it("gives a request that two records name one row, and counts it once", () => {
    const { rows, badge } = both(stateOf([
      item({ id: "a", status: "blocked", issue: 7, blocked_reason: "r" }),
      item({ id: "a", status: "blocked", issue: 7, blocked_reason: "r" }),
    ]));
    expect(rows.map((r) => r.id)).toEqual(["a"]);
    expect(badge).toBe(1);
  });

  it("leaves out a request the person has just answered", () => {
    const { badge } = both(stateOf([item({ id: "a", status: "blocked" }), item({ id: "b", status: "blocked" })]), (id) => id === "a");
    expect(badge).toBe(1);
  });

  it("always equals the tab count, whatever mix of states there is", () => {
    const statuses = ["running", "queued", "blocked", "pr_open", "paused", "in_review", "escalated", "needs_info", "waiting_trust", "merged", "queued_to_merge"];
    let seed = 12345;
    const rand = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let round = 0; round < 300; round++) {
      const n = rand(9);
      const items = Array.from({ length: n }, (_, i) => item({
        id: `wi-${rand(6)}`, // ids collide on purpose: the same request in more than one record
        status: statuses[rand(statuses.length)] as never,
        issue: rand(3) === 0 ? null : rand(4) + 1,
        pr: rand(2) === 0 ? null : 10 + i,
        blocked_reason: rand(2) === 0 ? "held" : null,
        title: `t${rand(5)}`,
      }));
      const acted = new Set(Array.from({ length: rand(3) }, () => `wi-${rand(6)}`));
      const { rows, badge, tabCount, signals } = both(stateOf(items), (id) => acted.has(id));
      expect(badge).toBe(tabCount);
      expect(needingRows(rows, signals)).toHaveLength(badge);
      expect(blockedNeedingCount(rows, signals)).toBeLessThanOrEqual(badge);
      // never more than the requests there are, and a request that is only going is never counted
      expect(badge).toBeLessThanOrEqual(rows.length);
      expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
      if (new Set(items.map((i) => i.id)).size === items.length) for (const r of needingRows(rows, signals)) expect(["running", "queued", "paused", "merged"]).not.toContain(r.status);
    }
  });
});

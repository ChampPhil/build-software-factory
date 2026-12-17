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
const PAUSED_ITEM: Partial<WorkItemDoc> = {
  status: "queued",
  waiting: "Claude's usage limit was reached. The factory carries on by itself and tries again every few hours.",
  paused: { until: null, reason_plain: "Claude's usage limit was reached. The factory carries on by itself and tries again every few hours.", hits: 1, first_hit_at: "2026-06-10T10:00:00Z" },
};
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
      item({ id: "e", ...PAUSED_ITEM }),
      item({ id: "f", pr: 9, ...PAUSED_ITEM }),
    ]));
    expect(rows).toHaveLength(6);
    // A request waiting for a usage limit is calm: it is neither blocked nor waiting on the person, even with a pull request open.
    expect(rows.filter((r) => r.status === "paused").map((r) => r.id).sort()).toEqual(["e", "f"]);
    expect(badge).toBe(2);
    expect(tabCount).toBe(2);
  });

  it("shows a paused request as paused in every list, open, and out of 'In progress', 'Needs you' and the blocked count", () => {
    const { rows, signals } = both(stateOf([item({ id: "p", pr: 9, ...PAUSED_ITEM })]));
    const [row] = rows;
    expect(row?.status).toBe("paused");
    expect(row?.open).toBe(true);
    expect(row?.blocked).toBeUndefined();
    expect(row?.pause?.paused.reason_plain).toContain("usage limit");
    const byId = (id: string) => REQUEST_FILTERS.find((f) => f.id === id)!.fits(row!, signals);
    expect(byId("open")).toBe(true);
    expect(byId("needs")).toBe(false);
    expect(byId("running")).toBe(false);
    expect(blockedNeedingCount(rows, signals)).toBe(0);
  });

  it("still counts a paused request that truly needs the person, by the same rule as any other", () => {
    const { rows, badge } = both(stateOf([item({ id: "p", ...PAUSED_ITEM })]), () => false);
    expect(badge).toBe(0);
    const ledger = ledgerFromState(stateOf([item({ id: "p", ...PAUSED_ITEM })]));
    const needs = needsFrom({ ledger, pulls: [], issues: [], proposed: [], live: { active: [], stalled: [] } });
    expect(needsYouCount(rows, signalsForRows(needs, [], rows, () => false))).toBe(0);
    // Something else names it as waiting on the person (here, a hold on the request itself): then it is counted, once.
    const held = both(stateOf([item({ id: "p", status: "blocked", blocked_reason: "stuck" })]));
    expect(held.badge).toBe(1);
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
    const statuses = ["running", "queued", "blocked", "pr_open", "in_review", "escalated", "needs_info", "waiting_trust", "merged", "queued_to_merge"];
    let seed = 12345;
    const rand = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let round = 0; round < 300; round++) {
      const n = rand(9);
      const items = Array.from({ length: n }, (_, i) => item({
        id: `wi-${rand(6)}`, // ids collide on purpose: the same request in more than one record
        status: statuses[rand(statuses.length)] as never,
        ...(rand(5) === 0 ? PAUSED_ITEM : {}),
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

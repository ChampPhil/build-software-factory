import { describe, expect, it } from "vitest";
import { POLICY_CHECK } from "@bsf/shared";
import { amendmentSummary, isAmendment, settledAmendments, waitsOnOwner } from "../lib/amendments";

const pull = (n: number, extra: Record<string, unknown> = {}) =>
  ({
    number: n, title: "Amend the factory's sandbox", draft: false, html_url: `https://github.com/o/r/pull/${n}`,
    created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", user: null,
    labels: [], head: { ref: `factory/setup-${n}`, sha: "s" }, ...extra,
  }) as never;

describe("the Briefing's sandbox section", () => {
  it("knows an amendment by its label, or by the factory's title on its setup branch", () => {
    expect(isAmendment(pull(1))).toBe(true);
    expect(isAmendment(pull(2, { title: "Set up the software factory" }))).toBe(false);
    expect(isAmendment(pull(3, { title: "x", head: { ref: "feature", sha: "s" }, labels: [{ name: "factory:sandbox" }] }))).toBe(true);
  });

  it("reads what an amendment changes from its focus line", () => {
    const body = "### Key things to focus on\n\n- **What this amendment changes** — adds 2 outbound hosts; no new secrets (https://x)\n- **Other** — y";
    expect(amendmentSummary(body)).toBe("adds 2 outbound hosts; no new secrets (https://x)");
    expect(amendmentSummary("no such line")).toBeNull();
  });

  it("says it waits on the owner only when policy asked for a person", () => {
    expect(waitsOnOwner([{ name: POLICY_CHECK, status: "completed", conclusion: "action_required" }])).toBe(true);
    expect(waitsOnOwner([{ name: POLICY_CHECK, status: "in_progress", conclusion: null }])).toBe(true);
    expect(waitsOnOwner([{ name: POLICY_CHECK, status: "completed", conclusion: "success" }])).toBe(false);
    expect(waitsOnOwner([])).toBe(false);
  });

  it("tells merged, no-longer-needed and closed apart, newest first", () => {
    const s = settledAmendments([
      pull(1, { merged_at: "2026-12-02T00:00:00Z" }),
      pull(2, { closed_at: "2026-12-03T00:00:00Z", labels: [{ name: "factory:not-needed" }] }),
      pull(3, { closed_at: "2026-12-01T00:00:00Z" }),
    ]);
    expect(s.map((x) => [x.number, x.how])).toEqual([[2, "not_needed"], [1, "merged"], [3, "closed"]]);
  });
});

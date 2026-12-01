import { describe, expect, it } from "vitest";
import { parseMarkdown, plainText } from "../lib/markdown";
import { settleLive, signalsFrom, verdictOf } from "../lib/truth";
import { reasonText, routingSentence } from "../lib/reasons";
import { groupInstalled, ruleName } from "../lib/rules";
import { visibleRuns } from "../lib/run-list";
import { REQUEST_FILTERS, STALL_MS, needsFrom, summaryOf, workflowName, type Request } from "../lib/view";
import type { LedgerFile, LiveFile, StoredRoleReport } from "../lib/types";
import type { PullSummary } from "../lib/github";

/** The tests for the dashboard audit fixes: Markdown, which live run to believe, reasons, rule names, and the run list. */

const NOW = new Date("2026-11-30T12:00:00Z");
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();
const live = (run: string, work_item: string, ageMs: number): LiveFile => ({ schema: "live/1", run, work_item, pipeline: "product_work", step: "builder", started_at: ago(ageMs) });
const ledger = (over: Partial<LedgerFile> = {}): LedgerFile => ({ schema: "ledger/1", updated_at: "", open: [], recent: [], merge_queue: [], ...over });
const pull = (number: number, labels: string[], draft = false): PullSummary => ({
  number, title: `PR ${number}`, draft, html_url: "", created_at: "", updated_at: "", user: null, labels: labels.map((name) => ({ name })), head: { ref: "b", sha: "s" },
});

describe("markdown", () => {
  it("reads headings, bold, code, lists and links into blocks", () => {
    const blocks = parseMarkdown("## Plan\n\nDo **this** with `code`.\n\n- one\n- two\n\n[docs](https://example.com)");
    expect(blocks.map((b) => b.t)).toEqual(["h", "p", "list", "p"]);
  });

  it("only links http and https, so a javascript: link is plain text", () => {
    const [p] = parseMarkdown("[x](javascript:alert(1))");
    expect(JSON.stringify(p)).not.toContain("\"t\":\"link\"");
  });

  it("turns Markdown into one line of plain words", () => {
    expect(plainText("## Title\n\n**Bold** and `code` <!-- hidden -->")).toBe("Title Bold and code");
  });

  it("cuts long text with an ellipsis", () => {
    expect(plainText("a".repeat(50), 10).length).toBeLessThanOrEqual(11);
  });
});

describe("which live run to believe", () => {
  it("drops a live file whose run has a finished record", () => {
    const r = settleLive({ live: [live("run-1", "wi-1", 60_000)], finishedRunIds: ["run-1"], ledger: ledger({ open: [{ work_item: "wi-1", pipeline: "product_work", status: "running" }] }), now: NOW });
    expect(r.active).toEqual([]);
    expect(r.stalled).toEqual([]);
  });

  it("drops a live file for a request that is already in review or merged", () => {
    const r = settleLive({
      live: [live("a", "wi-review", 60_000), live("b", "wi-merged", 60_000)],
      finishedRunIds: [],
      ledger: ledger({ open: [{ work_item: "wi-review", pipeline: "product_work", status: "in_review" }], recent: [{ work_item: "wi-merged", status: "merged" }] }),
      now: NOW,
    });
    expect(r.active).toEqual([]);
  });

  it("keeps only the newest live file of a request", () => {
    const r = settleLive({
      live: [live("old", "wi", 20 * 60_000), live("new", "wi", 60_000)],
      finishedRunIds: [],
      ledger: ledger({ open: [{ work_item: "wi", pipeline: "product_work", status: "running" }] }),
      now: NOW,
    });
    expect(r.active.map((l) => l.run)).toEqual(["new"]);
  });

  it("calls a run stalled once it is past the limit and the ledger still says running", () => {
    const r = settleLive({ live: [live("x", "wi", STALL_MS + 60_000)], finishedRunIds: [], ledger: ledger({ open: [{ work_item: "wi", pipeline: "product_work", status: "running" }] }), now: NOW });
    expect(r.active).toEqual([]);
    expect(r.stalled.map((l) => l.run)).toEqual(["x"]);
  });

  it("does not call a request stalled when it is only waiting on an answer", () => {
    const r = settleLive({ live: [live("x", "wi", STALL_MS * 2)], finishedRunIds: [], ledger: ledger({ open: [{ work_item: "wi", pipeline: "product_work", status: "needs_info" }] }), now: NOW });
    expect(r.stalled).toEqual([]);
  });

  it("only judges by age when there is no ledger yet", () => {
    const r = settleLive({ live: [live("x", "wi", 60_000)], finishedRunIds: [], ledger: null, now: NOW });
    expect(r.active).toHaveLength(1);
  });
});

describe("verifier verdicts", () => {
  const report = (...captions: string[]): StoredRoleReport => ({
    role: "verifier", attempt: 1, media_prefix: "", report: { blocks: captions.map((caption) => ({ type: "file", file: "a.png", caption })) },
  });

  it("collects FAIL and PASS lines without their labels", () => {
    const v = verdictOf(report("FAIL: the loading screen never shows", "PASS: the button works", "A note with no verdict"));
    expect(v.failures).toEqual(["the loading screen never shows"]);
    expect(v.passes).toEqual(["the button works"]);
  });

  it("has no verdict for a missing report", () => {
    expect(verdictOf(null)).toEqual({ failures: [], passes: [] });
  });
});

describe("one list of what needs a person", () => {
  const open = [{ work_item: "wi-1", pipeline: "product_work" as const, status: "in_review", pr: 72 }];

  it("adds a failed card for a draft whose verifier failed and nothing is running", () => {
    const needs = needsFrom({ ledger: ledger({ open }), pulls: [pull(72, ["factory:product-work"], true)], issues: [], candidates: [], verdicts: { "wi-1": ["tests failed"] }, live: { active: [], stalled: [] }, now: NOW });
    expect(needs.map((n) => n.kind)).toEqual(["failed"]);
  });

  it("does not call it failed while a run is working on it", () => {
    const needs = needsFrom({ ledger: ledger({ open }), pulls: [pull(72, ["factory:product-work"], true)], issues: [], candidates: [], verdicts: { "wi-1": ["tests failed"] }, live: { active: [live("r", "wi-1", 1000)], stalled: [] }, now: NOW });
    expect(needs).toEqual([]);
  });

  it("adds a stalled card for a stalled live run", () => {
    const l = live("r", "wi-2", STALL_MS + 1000);
    const needs = needsFrom({ ledger: ledger({ open: [{ work_item: "wi-2", pipeline: "product_work", status: "running" }] }), pulls: [], issues: [], candidates: [], live: { active: [], stalled: [l] }, now: NOW });
    expect(needs.map((n) => n.kind)).toEqual(["stalled"]);
  });

  it("makes the Requests tabs agree with the Waiting on you list", () => {
    const l = live("r", "wi-2", STALL_MS + 1000);
    const needs = needsFrom({ ledger: ledger({ open: [{ work_item: "wi-2", pipeline: "product_work", status: "running" }] }), pulls: [], issues: [], candidates: [], live: { active: [], stalled: [l] }, now: NOW });
    const signals = signalsFrom(needs, []);
    const request = { id: "wi-2", status: "running", open: true } as unknown as Request;
    const tab = (id: string) => REQUEST_FILTERS.find((f) => f.id === id)!.fits(request, signals);
    expect(tab("needs")).toBe(true);
    expect(tab("running")).toBe(false);
  });
});

describe("summaries", () => {
  it("never leaves a quote marker or bullet at the front", () => {
    expect(summaryOf("> **Adds** the screen\n> - and the test")).toEqual(expect.arrayContaining([expect.not.stringMatching(/^[>\-*]/)]));
  });
});

describe("reasons in plain words", () => {
  it("replaces a legacy failure message with a sentence a person can read", () => {
    expect(routingSentence({ by: "chief_of_staff", reason: "triage failed: unusable output, no JSON" }, "product work")).toBe("Sent to product work by default because the router could not answer.");
  });

  it("explains a reason code", () => {
    expect(reasonText("routing_fallback")).not.toContain("_");
  });

  it("leaves no file names or Markdown in a recorded reason", () => {
    expect(reasonText("see `triage.json` for **details**")).not.toMatch(/json|\*\*|`/);
  });

  it("is empty for no reason", () => {
    expect(reasonText(null)).toBe("");
  });
});

describe("rule names", () => {
  it("makes a quoted source sentence into a short name", () => {
    expect(ruleName('"always run the linter before merge"')).toBe("Always run the linter before merge.");
  });

  it("groups installed rules by what kind of guard they are", () => {
    const c = (id: string, fix: string) => ({ id, problem_class: id, occurrences: 2, sources: [], proposed_fix: fix, status: "installed" }) as never;
    const groups = groupInstalled([c("a", "static_rule"), c("b", "verification"), c("c", "practice")]);
    expect(groups.map((g) => [g.kind.id, g.items.length])).toEqual(expect.arrayContaining([["static", 1], ["runtime", 1]]));
  });
});

describe("the run list", () => {
  const file = { id: "run-1", work_item: "wi", pipeline: "product_work", outcome: "draft_pr", started_at: ago(3_600_000), duration_sec: 600, cost_usd: 1, pr: 72 };

  it("lets the finished record win over a leftover live row for the same run", () => {
    const rows = visibleRuns({ live: [live("run-1", "wi", 60_000)], files: [file], open: [] });
    expect(rows.map((r) => [r.source, r.outcome])).toEqual([["file", "draft_pr"]]);
  });

  it("lists a stalled run as stopped, not running", () => {
    const rows = visibleRuns({ live: [], stalled: [live("run-2", "wi-2", STALL_MS + 1000)], files: [], open: [] });
    expect(rows.map((r) => r.outcome)).toEqual(["stalled"]);
  });
});

describe("workflow names", () => {
  it("names a workflow from its file, path or run name", () => {
    expect(workflowName("factory-budget-settle.yml")).toBe("Settle spend");
    expect(workflowName(".github/workflows/factory-merge.yml")).toBe("Merge");
    expect(workflowName("factory-something-new")).toBe("Something new");
  });
});

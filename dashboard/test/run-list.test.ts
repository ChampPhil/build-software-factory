import { describe, expect, it } from "vitest";
import { visibleRuns } from "../lib/run-list";

describe("runs visible once a pull request exists", () => {
  const live = { run: "run-live", work_item: "wi-live", pipeline: "product_work", started_at: "2026-11-02T00:00:00Z", cost_usd_so_far: 0.2 };
  const file = { id: "run-file", work_item: "wi-file", pipeline: "product_work", outcome: "failed", started_at: "2026-11-01T00:00:00Z", duration_sec: 10, cost_usd: 1.5, pr: 4 };

  it("lists live rows, then run files, then an open ledger item with a PR", () => {
    const rows = visibleRuns({
      live: [live],
      files: [file],
      open: [
        { work_item: "wi-file", pipeline: "product_work", pr: 9 },
        { work_item: "wi-pr", pipeline: "gardening", pr: 12, created_at: "2026-11-03T00:00:00Z" },
        { work_item: "wi-none", pipeline: "product_work", pr: null },
      ],
    });
    expect(rows.map((r) => [r.source, r.work_item, r.outcome, r.pr])).toEqual([
      ["live", "wi-live", "running", null],
      ["file", "wi-file", "draft_pr", 4],
      ["ledger", "wi-pr", "draft_pr", 12],
    ]);
  });

  it("shows a ledger pull request when there are no live jobs and no run files", () => {
    const rows = visibleRuns({
      live: [],
      files: [],
      open: [{ work_item: "wi-pr", pipeline: "product_work", pr: 3, created_at: "2026-11-04T00:00:00Z" }],
    });
    expect(rows).toEqual([
      {
        id: "wi-pr",
        work_item: "wi-pr",
        pipeline: "product_work",
        outcome: "draft_pr",
        started_at: "2026-11-04T00:00:00Z",
        duration_sec: null,
        cost: 0,
        pr: 3,
        source: "ledger",
      },
    ]);
  });

  it("ignores a ledger pr that is not a positive number", () => {
    expect(visibleRuns({ live: [], files: [], open: [{ work_item: "wi", pipeline: "product_work", pr: 0 }] })).toEqual([]);
  });

  it("shows just-sent pending requests, queued items, running ledger items, and requeued step failures", () => {
    const rows = visibleRuns({
      live: [],
      files: [],
      open: [
        { work_item: "wi-run", pipeline: "product_work", status: "running", source_ref: "#71", created_at: "2026-11-30T10:00:00Z" },
        {
          work_item: "wi-retry",
          pipeline: "product_work",
          status: "queued",
          source_ref: "#72",
          requeues: 1,
          last_error: "Triage wrote an invalid output file.",
          created_at: "2026-11-30T10:01:00Z",
        },
      ],
      pending: [
        {
          issue: 73,
          url: "https://github.com/o/r/issues/73",
          kind: "feature",
          pipeline: "product_work",
          title: "Add CSV export",
          details: "Export rows",
          goal: "",
          created_at: "2026-11-30T10:02:00Z",
        },
        // Issue #71 is already in `open`, so it must not be duplicated by `pending`.
        {
          issue: 71,
          url: "https://github.com/o/r/issues/71",
          kind: "feature",
          pipeline: "product_work",
          title: "Already in ledger",
          details: "",
          goal: "",
          created_at: "2026-11-30T10:00:00Z",
        },
      ],
    });
    expect(rows.map((r) => [r.source, r.work_item, r.outcome, r.step, r.reason ?? null])).toEqual([
      ["ledger", "wi-retry", "failed", "queued", "Triage wrote an invalid output file."],
      ["ledger", "wi-run", "running", "starting", null],
      ["pending", "issue-73", "running", "starting", null],
    ]);
  });
});

describe("a request that was retried shows when its present attempt began", () => {
  it("reads the time it entered its state, not the time the request was first opened", () => {
    const rows = visibleRuns({
      live: [],
      files: [],
      open: [
        { work_item: "wi-a", pipeline: "product_work", status: "running", created_at: "2026-11-02T18:00:00Z", updated_at: "2026-11-02T20:00:00Z" },
        { work_item: "wi-b", pipeline: "product_work", status: "queued", created_at: "2026-11-02T18:00:00Z" },
      ],
    });
    expect(rows.find((r) => r.work_item === "wi-a")?.started_at).toBe("2026-11-02T20:00:00Z");
    // A record from before updated_at was carried still reads, from the one time it has.
    expect(rows.find((r) => r.work_item === "wi-b")?.started_at).toBe("2026-11-02T18:00:00Z");
  });
});

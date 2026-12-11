import { describe, it, expect } from "vitest";
import { activityFrom, describeTool, testSummary } from "../src/lib/stream-events.js";
import { LiveReporter, liveSummary, liveTitle, parseLiveSummary, shouldPublish, standingOf, statusComment, stepSummary, watch, STATUS_MARK, type LiveIO, type PullCheck } from "../src/commands/live.js";
import { scanUsage } from "../src/commands/budget.js";
import { awfCost } from "../src/lib/awf-cost.js";

/**
 * The live reporter: what a running agent is doing, from the files gh-aw
 * writes as it works. The lines below have the shapes of a real triage run's
 * stream (firewall output mixed in, thinking blocks, a background task, a safe
 * output, the closing result), with made-up content.
 */

const ev = (o: unknown): string => JSON.stringify(o);
const STREAM = [
  "[INFO] Starting containers...",
  " Container awf-squid Created ",
  ev({ type: "system", subtype: "init", cwd: "/home/runner/work/app/app", tools: ["Bash"] }),
  ev({ type: "assistant", message: { content: [{ type: "thinking", thinking: "" }] } }),
  ev({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "cat /tmp/gh-aw/agent/bsf/repo-prose.md; echo ---" } }] } }),
  ev({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "# Conventions" }] } }),
  ev({ type: "assistant", message: { content: [{ type: "tool_use", id: "t2", name: "Read", input: { file_path: "/home/runner/work/app/app/README.md" } }] } }),
  ev({ type: "assistant", message: { content: [{ type: "tool_use", id: "t3", name: "Bash", input: { command: "npm test", description: "Run the test suite" } }] } }),
  ev({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t3", is_error: true, content: "Tests: 2 failed, 40 passed" }] } }),
  ev({ type: "system", subtype: "task_started", description: "Search the repo" }),
  ev({ type: "assistant", message: { content: [{ type: "text", text: "The word is already spelled right. I will ask the author." }] } }),
  ev({ type: "assistant", message: { content: [{ type: "tool_use", id: "t4", name: "mcp__safeoutputs__noop", input: { message: "needs_info" } }] } }),
  ev({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.009 }),
  '{"type":"assistant","message":{"content":[{"type":"tool_use"', // cut mid-write
].join("\n");

describe("the stream, as lines a person can follow", () => {
  it("turns each tool call, test result and remark into one line, and skips everything else", () => {
    expect(activityFrom(STREAM).map((a) => `${a.kind}: ${a.text}`)).toEqual([
      "tool: Running cat /tmp/gh-aw/agent/bsf/repo-prose.md; echo ---",
      "tool: Reading README.md",
      "tool: Run the test suite",
      "result: tests: 2 failed, 40 passed",
      "say: The word is already spelled right.",
      "tool: Finishing up",
      "done: Finished",
    ]);
  });

  it("names tools in words, paths as the repository knows them", () => {
    expect(describeTool("Edit", { file_path: "/workspace/src/app.ts" })).toBe("Editing src/app.ts");
    expect(describeTool("Read", { file_path: "/tmp/gh-aw/agent/bsf/work-item.json" })).toBe("Reading factory: work-item.json");
    expect(describeTool("mcp__playwright__browser_take_screenshot", {})).toBe("Browser: take screenshot");
    expect(describeTool("mcp__safeoutputs__create_pull_request", {})).toBe("Opening the pull request");
    expect(testSummary("Ran 12 tests. OK")).toBeNull();
    expect(testSummary("3 passing\n0 failing")).toBe("tests: 3 passed");
  });

  it("says a run stopped when it ended without success", () => {
    expect(activityFrom(ev({ type: "result", subtype: "error_max_turns", is_error: true }))).toEqual([{ kind: "done", text: "Stopped without finishing" }]);
  });
});

describe("spend, from the API proxy's metering", () => {
  // The stream's own usage undercounts output about ninefold; the proxy's
  // credits matched the final bill exactly on the probe.
  const usage = [
    '{"event":"token_usage","output_tokens":123,"ai_credits_this_response":21.73393,"ai_credits_total":21.73393}',
    '{"event":"token_usage","output_tokens":388,"ai_credits_this_response":0.86632,"ai_credits_total":22.60025}',
  ].join("\n");
  it("sums each request's credits, a cent each, which is the proxy's own running total", () => {
    expect(awfCost(usage)?.usd).toBeCloseTo(0.2260025, 6);
    expect(awfCost("")).toBeNull();
  });
  it("is what the budget's measure reads too", () => {
    expect(scanUsage(usage).credits).toBe(22.60025);
  });
});

describe("publishing", () => {
  it("writes when something changed and 30s passed, or when the 2-minute heartbeat is due", () => {
    expect(shouldPublish({ changed: true, lastAt: null, now: 0 })).toBe(true);
    expect(shouldPublish({ changed: true, lastAt: 0, now: 29_000 })).toBe(false);
    expect(shouldPublish({ changed: true, lastAt: 0, now: 30_000 })).toBe(true);
    expect(shouldPublish({ changed: false, lastAt: 0, now: 119_000 })).toBe(false);
    expect(shouldPublish({ changed: false, lastAt: 0, now: 120_000 })).toBe(true);
  });

  function harness(log: string[], usage: string[] = []) {
    let t = Date.parse("2026-12-04T12:00:00Z");
    const calls: { kind: string; title: string; summary: string; conclusion?: string }[] = [];
    const comments: string[] = [];
    let text = "";
    const io: LiveIO = {
      readLog: (offset) => ({ text: text.slice(offset), offset: text.length }),
      readUsage: () => usage.join("\n"),
      createCheck: async (title, summary) => {
        calls.push({ kind: "create", title, summary });
        return 7;
      },
      updateCheck: async (_id, title, summary, conclusion) => void calls.push({ kind: "update", title, summary, ...(conclusion === undefined ? {} : { conclusion }) }),
      upsertComment: async (id, body) => {
        comments.push(body);
        return id ?? 99;
      },
      now: () => new Date(t),
    };
    return {
      io,
      calls,
      comments,
      append: (l: string) => void (text += `${l}\n`),
      advance: (ms: number) => void (t += ms),
      log,
    };
  }

  it("tells the agent its limit at the start and each time its spending changes, so every role can plan inside it", async () => {
    const usage: string[] = [];
    const h = harness([], usage);
    const told: [number, number][] = [];
    const r = new LiveReporter({ ...h.io, writeLimits: (spent, cap) => void told.push([spent, cap]) }, { role: "verifier", workItem: "wi_1", capUsd: 3.53, attempt: 1 });
    expect(told).toEqual([[0, 3.53]]);
    usage.push(JSON.stringify({ input_tokens: 100, output_tokens: 10, ai_credits_this_response: 40 }));
    await r.tick();
    expect(told.at(-1)).toEqual([0.4, 3.53]);
    await r.tick();
    expect(told).toHaveLength(2);
  });

  it("writes no limit for a step that has no allowance", () => {
    const told: unknown[] = [];
    new LiveReporter({ ...harness([]).io, writeLimits: (...a) => void told.push(a) }, { role: "triage", workItem: null, capUsd: null, attempt: 1 });
    expect(told).toEqual([]);
  });

  it("creates the check at once, then updates it no more than every 30 seconds", async () => {
    const h = harness([]);
    const r = new LiveReporter(h.io, { role: "builder", workItem: "wi_1", capUsd: 2.5, attempt: 1 });
    await r.tick();
    h.append(ev({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "npm test" } }] } }));
    h.advance(5_000);
    await r.tick();
    h.advance(25_000);
    await r.tick();
    expect(h.calls.map((c) => c.kind)).toEqual(["create", "update"]);
    expect(h.calls[1]!.title).toBe("Builder: running npm test, 30s");
    h.advance(60_000);
    await r.tick(); // nothing new, heartbeat not due
    expect(h.calls).toHaveLength(2);
    h.advance(60_000);
    await r.tick(); // heartbeat
    expect(h.calls).toHaveLength(3);
  });

  it("never publishes a secret the sandbox registered, or one that looks like a token", async () => {
    const h = harness([]);
    const r = new LiveReporter(h.io, { role: "builder", workItem: null, capUsd: null, attempt: 1, redactValues: ["hunter2-database-password"] });
    h.append(ev({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "psql postgres://app:hunter2-database-password@db/app" } }] } }));
    h.append(ev({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "curl -H token=ghs_abcdefabcdefabcdefabcdef12345678" } }] } }));
    await r.tick();
    const all = JSON.stringify(h.calls);
    expect(all).not.toContain("hunter2-database-password");
    expect(all).not.toContain("ghs_abcdefabcdefabcdefabcdef12345678");
  });

  it("concludes the check with the outcome and writes a final line", async () => {
    const h = harness([], ['{"ai_credits_this_response":84,"ai_credits_total":84}']);
    const r = new LiveReporter(h.io, { role: "verifier", workItem: "wi_2", capUsd: 2.5, attempt: 2 });
    await r.tick();
    h.append(ev({ type: "result", subtype: "success", is_error: false }));
    h.advance(400_000);
    const final = await r.finish();
    expect(final.finished).toBe("success");
    const last = h.calls.at(-1)!;
    expect(last.conclusion).toBe("success");
    expect(last.title).toBe("Verifier: finished, $0.84 of $2.50, 6m 40s");
    expect(h.comments.at(-1)).toContain(STATUS_MARK("wi_2"));
    // The agent is done; its job is not, so the person is never told the step finished (#120: "Builder (finished)" for 34 minutes).
    expect(h.comments.at(-1)).toContain("Verifier, saving its work and handing on");
    expect(h.comments.at(-1)).not.toContain("finished");
    expect(stepSummary(final, new Date(Date.parse("2026-12-04T12:06:40Z")))).toContain("Spent $0.84 of its $2.50 cap.");
  });

  it("lists the pipeline's steps from its plan, with the one running marked", async () => {
    const h = harness([], []);
    const r = new LiveReporter(h.io, { role: "builder", workItem: "wi_4", capUsd: 2, attempt: 1, plan: () => ["triage", "spec", "builder", "verifier", "gate", "merge"] });
    await r.tick();
    expect(h.comments.at(-1)).toContain("Steps: Triage → Spec → **Builder** → Verifier → Checks → Merge");
  });

  it("keeps a machine-readable payload in the summary that the dashboard reads back", () => {
    const s = { role: "spec", workItem: "wi_3", startedAt: "2026-12-04T12:00:00.000Z", lines: [{ kind: "tool" as const, text: "Reading a--b.md", at: "2026-12-04T12:00:05.000Z" }], spentUsd: 0.1, capUsd: 1, attempt: 1, finished: null, heartbeatAt: "2026-12-04T12:00:05.000Z" };
    const now = new Date("2026-12-04T12:01:00Z");
    const p = parseLiveSummary(liveSummary(s, now));
    expect(p?.lines[0]?.text).toBe("Reading a--b.md");
    expect(p?.spent_usd).toBe(0.1);
    expect(liveTitle(s, now)).toBe("Spec: reading a--b.md, $0.10 of $1.00, 1m 0s");
    expect(parseLiveSummary("no payload")).toBeNull();
    expect(statusComment(s, { run: "https://github.com/o/r/actions/runs/1" }, now)).toContain("[Run](https://github.com/o/r/actions/runs/1)");
  });
});

describe("bsf watch", () => {
  it("follows the request: each new line once, between runs where it stands, until its PR is ready", async () => {
    const printed: string[] = [];
    const summary = (lines: string[]) =>
      liveSummary(
        { role: "builder", workItem: "wi_1", startedAt: "2026-12-04T12:00:00.000Z", lines: lines.map((text, i) => ({ kind: "tool" as const, text, at: `2026-12-04T12:00:0${i}.000Z` })), spentUsd: 0.2, capUsd: 2.5, attempt: 1, finished: null, heartbeatAt: "2026-12-04T12:00:00.000Z" },
        new Date("2026-12-04T12:01:00Z"),
      );
    const states = [summary(["Reading a.ts"]), summary(["Reading a.ts", "Editing a.ts"])];
    let tick = 0;
    await watch(
      {
        liveRecord: async () => (tick < 2 ? { step: "builder", progress: { check_id: 1 } } : null),
        standing: async () => standingOf({ status: "in_review", pr: 7, pull: { draft: tick < 4, state: "open", merged: false }, checks: [{ id: 1, name: "factory/gates", status: tick < 4 ? "in_progress" : "completed", conclusion: tick < 4 ? null : "success" }] }),
        check: async () => ({ status: "in_progress", conclusion: null, output: { title: "Builder: busy", summary: states[Math.min(tick, 1)]! } }),
        print: (l) => void printed.push(l),
        sleep: async () => void (tick += 1),
      },
      { maxTicks: 9 },
    );
    expect(printed).toEqual(["12:00:00  Reading a.ts", "== Builder: busy", "12:00:01  Editing a.ts", "== PR #7: waiting for its checks.", "== PR #7 is ready for review."]);
    expect(tick).toBe(4);
  });

  it("follows the gates and the verifier's feed, and ends saying which checks failed", async () => {
    const printed: string[] = [];
    const feed = liveSummary(
      { role: "verifier", workItem: "wi_1", startedAt: "2026-12-06T01:10:00.000Z", lines: [{ kind: "tool" as const, text: "Opening the invoice page", at: "2026-12-06T01:11:00.000Z" }], spentUsd: 0.01, capUsd: 2, attempt: 1, finished: null, heartbeatAt: "2026-12-06T01:11:00.000Z" },
      new Date("2026-12-06T01:12:00Z"),
    );
    let tick = 0;
    const checks = (): PullCheck[] => [
      { id: 1, name: "factory/gate-tests", status: "completed", conclusion: "success", output: { title: "Tests passed" } },
      { id: 2, name: "factory/pr-report", status: "completed", conclusion: "success", output: { title: "The PR shows its proof" } },
      { id: 3, name: "factory/live: verifier", status: tick < 1 ? "in_progress" : "completed", conclusion: null, output: { title: "Verifier: checking", summary: feed } },
      ...(tick < 2 ? [] : [{ id: 4, name: "factory/gates", status: "completed", conclusion: "failure", output: { title: "A planned gate did not pass", summary: "static: planned, success\nverification: planned, success\nagent: planned, failure \u2014 FAILED" } }]),
    ];
    const pull = { draft: false, state: "open", merged: false };
    await watch(
      {
        liveRecord: async () => null,
        pullChecks: async () => checks(),
        // The run stays parked on the gates for one look after they report.
        standing: async () => standingOf({ status: "in_review", pr: 153, pull, checks: checks(), parked: tick < 3 }),
        check: async () => null,
        print: (l) => void printed.push(l),
        sleep: async () => void (tick += 1),
      },
      { maxTicks: 9 },
    );
    expect(printed).toContain("01:11:00  Opening the invoice page");
    expect(printed).toContain("  factory/gate-tests: passed. Tests passed");
    expect(printed.some((l) => l.startsWith("  factory/gates: failed. A planned gate did not pass"))).toBe(true);
    expect(printed.at(-1)).toBe("== PR #153: checks failed: factory/gates (agent verification)");
    expect(printed.join("\n")).not.toContain("ready for review");
    expect(tick).toBe(3);
  });

  it("calls a pull request ready only when it is ready and its checks pass", () => {
    const pull = { draft: false, state: "open", merged: false };
    const gates = { id: 1, name: "factory/gates", status: "completed", conclusion: "success" };
    const report = (conclusion: string | null) => ({ id: 2, name: "factory/pr-report", status: conclusion === null ? "in_progress" : "completed", conclusion });
    const line = (checks?: PullCheck[]) => standingOf({ status: "in_review", pr: 7, pull, ...(checks === undefined ? {} : { checks }) }).line;
    expect(line()).toBe("PR #7: waiting for its checks.");
    expect(line([gates, report(null)])).toBe("PR #7: waiting for its checks.");
    expect(line([gates, report("failure")])).toBe("PR #7: checks failed: factory/pr-report");
    expect(line([gates, report("success")])).toBe("PR #7 is ready for review.");
    // A check run again is judged by its newest run.
    expect(line([{ ...report("failure"), id: 0 }, gates, report("success")])).toBe("PR #7 is ready for review.");
  });

  it("puts a step's live check on the pull request's commit, not the merge commit", async () => {
    const { liveCommit } = await import("../src/commands/live.js");
    const env = { GITHUB_SHA: "merge", GITHUB_EVENT_PATH: "e.json" };
    expect(liveCommit(env, () => JSON.stringify({ pull_request: { head: { sha: "head" } } }))).toBe("head");
    expect(liveCommit(env, () => JSON.stringify({ inputs: {} }))).toBe("merge");
  });

  it("says where a request stands, and ends only when nothing more will happen", () => {
    const at = (status: string, pr: number | null = null, pull: { draft: boolean; state: string; merged: boolean } | null = null) => standingOf({ status, pr, pull });
    expect(at("queued")).toMatchObject({ done: false });
    expect(at("needs_info").line).toContain("Waiting on you");
    expect(at("escalated")).toMatchObject({ done: false });
    expect(at("rejected")).toMatchObject({ done: true });
    expect(at("in_review", 4, { draft: false, state: "closed", merged: true })).toEqual({ line: "PR #4 merged.", done: true });
  });
});

describe("the pull request's progress line", () => {
  it("goes under the report's marker, is replaced in place, and comes out leaving the body as it was", async () => {
    const { withProgressLine } = await import("../src/commands/live.js");
    const body = "<!-- bsf:pr-report v1 -->\n\n### Summary\n\n> Added the export.  \n";
    const on = withProgressLine(body, "The builder is working on this now.");
    expect(on.startsWith("<!-- bsf:pr-report v1 -->\n<!-- bsf:live-pr -->\n> **In progress.** The builder is working on this now.")).toBe(true);
    const again = withProgressLine(on, "The verifier is working on this now.");
    expect(again.match(/In progress/g)).toHaveLength(1);
    expect(again).toContain("verifier");
    expect(withProgressLine(again, null)).toBe(body);
  });

  it("goes first in a body the report has not written yet, and nothing changes without one", async () => {
    const { withProgressLine } = await import("../src/commands/live.js");
    expect(withProgressLine("Draft.", "x").startsWith("<!-- bsf:live-pr -->")).toBe(true);
    expect(withProgressLine(withProgressLine("Draft.", "x"), null)).toBe("Draft.");
    expect(withProgressLine("Draft.", null)).toBe("Draft.");
  });
});

describe("the activity a finished step keeps", () => {
  it("holds the whole feed, and numbers a second step of the same role and attempt", async () => {
    const { activityDoc, activityPath } = await import("../src/commands/live.js");
    const lines = Array.from({ length: 40 }, (_, i) => ({ kind: "tool" as const, text: `line ${i}`, at: "2026-12-04T00:00:00Z" }));
    const doc = activityDoc(
      { role: "builder", workItem: "wi_1", startedAt: "2026-12-04T00:00:00Z", lines, spentUsd: 0.4, capUsd: 2, attempt: 2, finished: "success", heartbeatAt: "2026-12-04T00:01:00Z" },
      { actionsRun: 77, checkId: 5, runUrl: "https://github.com/o/r/actions/runs/77", now: new Date("2026-12-04T00:02:00Z") },
    );
    expect(doc.lines).toHaveLength(40);
    expect(doc).toMatchObject({ actions_run: 77, check_id: 5, spent_usd: 0.4, finished: "success" });
    expect(activityPath(77, "builder", 2, [])).toBe("activity/77/builder-2.json");
    expect(activityPath(77, "builder", 2, ["activity/77/builder-2.json"])).toBe("activity/77/builder-2-2.json");
  });
});

describe("watch against a failing GitHub", () => {
  it("says a spent limit once and waits minutes, not seconds", async () => {
    const printed: string[] = [];
    const waits: number[] = [];
    await watch(
      {
        liveRecord: async () => {
          throw new Error("gh: API rate limit exceeded for user ID 1. request ID A:B timestamp x.");
        },
        standing: async () => ({ line: "", done: false }),
        check: async () => null,
        print: (l) => void printed.push(l),
        sleep: async (ms) => void waits.push(ms),
      },
      { maxTicks: 5 },
    );
    expect(printed).toHaveLength(1);
    expect(Math.min(...waits)).toBeGreaterThanOrEqual(5 * 60_000);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

// An in-memory data ref, so the lifecycle is tested for what it writes, not
// for the Git Data API calls the store makes (dataref-api.test.ts covers those).
const files = new Map<string, string>();
const commits: string[] = [];
vi.mock("../src/lib/store.js", async (orig) => {
  const real = await orig<typeof import("../src/lib/store.js")>();
  class FactoryStore {
    data = {
      read: async (p: string) => files.get(p) ?? null,
      readJson: async (p: string) => (files.has(p) ? (JSON.parse(files.get(p)!) as unknown) : null),
      list: async (prefix: string) => [...files.keys()].filter((k) => k.startsWith(prefix)),
      preload: async () => undefined,
      updateJson: async (p: string, step: (c: unknown) => { next: unknown; result: unknown }) => {
        const r = step(files.has(p) ? JSON.parse(files.get(p)!) : null);
        if (r.next !== null) files.set(p, JSON.stringify(r.next));
        return r.result;
      },
    };
    async get<T>(p: string): Promise<T | null> {
      const t = files.get(p);
      return t === undefined ? null : (JSON.parse(t) as T);
    }
    async ledger(now: string) {
      return (await this.get(real.LEDGER)) ?? real.emptyLedger(now);
    }
    async put(changes: { path: string; content: string | null }[], message: string) {
      for (const c of changes) {
        if (c.content === null) files.delete(c.path);
        else {
          const schema = real.schemaFor(c.path);
          if (schema !== null) (await import("../src/lib/schema.js")).assertValid(schema, JSON.parse(c.content));
          files.set(c.path, c.content);
        }
      }
      commits.push(message);
      return "sha";
    }
  }
  return { ...real, FactoryStore };
});

const { startRun, finishRun, gateVerdicts, plannedGates, runRecord, gateFailuresPath, reapStaleRuns, prClosed, dropItems, clearHeldChange, advanceLiveFromSteps, furthestLiveStep, stepsFromRef, stepsForRecord, measuredCost, openedRunRecord, finishStalledRuns } = await import("../src/commands/run-lifecycle.js");

const WI = "wi_01M7XHGA7F5CNWC3BD3BSP0WYW";
const RUN = "run_01M7XHGA7F5CNWC3BD3BSP0WYX";
const item = (status = "queued") => ({
  schema: "work-item/1",
  id: WI,
  created_at: "2026-11-20T00:00:00Z",
  source: { kind: "issue", ref: "#9", actor: "someone" },
  trigger_class: "request",
  pipeline: "product_work",
  title: "Show the total",
  body: "",
  priority: "normal",
  fingerprint: `sha256:${"a".repeat(64)}`,
  status,
  runs: [],
  pr: null,
});

function fakeGh(checks: { name: string; status: string; conclusion: string | null; text?: string }[][], head = "abc1234") {
  const sent: { method: string; path: string; body: unknown }[] = [];
  const dispatched: Record<string, string>[] = [];
  let poll = 0;
  const gh = {
    repo: "o/r",
    pull: async () => ({ number: 5, draft: true, node_id: "PR_x", head: { sha: head }, labels: [] }),
    get: async (path: string) => {
      if (path.includes("/check-runs")) {
        const now = checks[Math.min(poll++, checks.length - 1)] ?? [];
        return { check_runs: now.map((c) => ({ ...c, output: { title: c.name, summary: "s", text: c.text ?? null } })) };
      }
      throw new Error(`unexpected GET ${path}`);
    },
    send: async (method: string, path: string, body: unknown) => {
      sent.push({ method, path, body });
      return {};
    },
    markReady: async () => {
      sent.push({ method: "READY", path: "", body: null });
    },
    dispatchWorkflow: async (_w: string, _r: unknown, inputs: Record<string, string>) => {
      dispatched.push(inputs);
    },
  };
  return { gh: gh as never, sent, dispatched };
}

const base = { workItem: WI, runId: RUN, maxAttempts: 3, buildResult: "success", now: () => "2026-11-20T01:00:00Z", waitMs: 60_000, pollMs: 1, sleep: async () => undefined };

beforeEach(() => {
  files.clear();
  commits.length = 0;
});

describe("startRun", () => {
  it("moves a queued item to running and records the run as live", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item()));
    const r = await startRun({ gh: fakeGh([]).gh, workItem: WI, attempt: 1, escalate: false, firstStep: "triage", now: "2026-11-20T00:30:00Z", runId: RUN });
    expect(r.status).toBe("running");
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("running");
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).runs).toEqual([RUN]);
    expect(files.has(`live/${RUN}.json`)).toBe(true);
    expect(JSON.parse(files.get("ledger.json")!).open[0].status).toBe("running");
  });

  it("refuses an item that is not queued, so a second dispatch cannot start it again", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("in_review")));
    const r = await startRun({ gh: fakeGh([]).gh, workItem: WI, attempt: 1, escalate: false, firstStep: "builder", now: "2026-11-20T00:30:00Z" });
    expect(r).toMatchObject({ runId: "", status: "not_claimed" });
    expect(commits).toEqual([]);
  });

  it("escalates past the cap and records no live run", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    const r = await startRun({ gh: fakeGh([]).gh, workItem: WI, attempt: 4, escalate: true, firstStep: "builder", now: "2026-11-20T00:30:00Z", runId: RUN });
    expect(r.status).toBe("escalated");
    expect(files.has(`live/${RUN}.json`)).toBe(false);
  });
});

describe("gateVerdicts", () => {
  it("reads static and verification from the gate checks, and the aggregate as the backstop", () => {
    expect(gateVerdicts([{ name: "factory/gate-static", status: "completed", conclusion: "failure", title: null, summary: null, text: null }]).staticGate).toBe("failed");
    expect(gateVerdicts([{ name: "factory/gates", status: "completed", conclusion: "failure", title: null, summary: null, text: null }]).verificationGate).toBe("failed");
    const pass = gateVerdicts([
      { name: "factory/gate-static", status: "completed", conclusion: "success", title: null, summary: null, text: null },
      { name: "factory/gate-tests", status: "completed", conclusion: "success", title: null, summary: null, text: null },
    ]);
    expect(pass).toEqual({ staticGate: "passed", verificationGate: "passed" });
  });
});

describe("gateVerdicts with proofs", () => {
  const c = (name: string, conclusion: string | null) => ({ name, status: "completed", conclusion, title: null, summary: null, text: null });
  it("counts a failed proof as a failed code check, so it goes back to the builder like a static rule", () => {
    const v = gateVerdicts([c("factory/gate-static", "success"), c("factory/gate-formal", "failure"), c("factory/gate-tests", "success")]);
    expect(v).toEqual({ staticGate: "failed", verificationGate: "passed" });
  });

  it("does not count a proof as one of the tests", () => {
    const v = gateVerdicts([c("factory/gate-static", "success"), c("factory/gate-formal", "success")]);
    expect(v).toEqual({ staticGate: "passed", verificationGate: "skipped" });
  });

  it("reads a proof the aggregate planned and that failed", () => {
    const planned = plannedGates("static: planned, success\nformal: planned, failure \u2014 FAILED\nverification: planned, success");
    expect(planned.get("formal")).toEqual({ passed: false, ran: true });
    expect(planned.get("static")).toEqual({ passed: true, ran: true });
  });
});

describe("the run record's code-check gate with proofs", () => {
  const c = (name: string, conclusion: string) => ({ name, status: "completed", conclusion, title: null, summary: null, text: null });
  const record = (checks: ReturnType<typeof c>[]) =>
    (runRecord({
      runId: RUN, workItem: WI, pipeline: "product_work", startedAt: "2026-11-20T00:00:00Z", endedAt: "2026-11-20T00:05:00Z", attempt: 1,
      report: { next: "retry", reason: "the proofs failed", pr: 5, attempt: 2 }, itemStatus: "queued", steps: [], checks, commit: "abc1234",
    }) as { gates: { gate: string; result: string }[] }).gates.map((g) => `${g.gate}:${g.result}`);

  it("is one gate: a failed proof fails it even when the static rules passed", () => {
    const gates = [c("factory/gate-static", "success"), c("factory/gate-formal", "failure"), c("factory/gate-tests", "success"), c("factory/gates", "failure")];
    expect(record(gates)).toEqual(["static:fail", "verification:pass"]);
  });

  it("passes when the static rules and the proofs both passed", () => {
    const gates = [c("factory/gate-static", "success"), c("factory/gate-formal", "success"), c("factory/gate-tests", "success")];
    expect(record(gates)).toEqual(["static:pass", "verification:pass"]);
  });
});

describe("finishRun", () => {
  beforeEach(() => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    files.set(`live/${RUN}.json`, "{}");
  });

  it("a run that ended before the build requeues the item and says so on the issue (fix 3)", async () => {
    const { gh, sent } = fakeGh([[]]);
    const r = await finishRun({ ...base, gh, attempt: 1, pr: null, buildResult: "skipped" });
    expect(r.next).toBe("requeued");
    const wi = JSON.parse(files.get(`work-items/${WI}.json`)!);
    expect(wi.status).toBe("queued");
    expect(wi.requeues).toBe(1);
    const comment = sent.find((x) => x.path.endsWith("/issues/9/comments"));
    expect(JSON.stringify(comment?.body)).toMatch(/could not finish the step/);
    expect(sent.some((x) => x.path.endsWith("/issues/9/labels"))).toBe(true);
  });

  it("escalates once it has been requeued twice (fix 3)", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify({ ...item("running"), requeues: 2 }));
    const { gh, sent } = fakeGh([[]]);
    const r = await finishRun({ ...base, gh, attempt: 1, pr: null, buildResult: "skipped" });
    expect(r.next).toBe("escalate");
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("escalated");
    expect(sent.some((x) => x.path.endsWith("/issues/9/comments"))).toBe(true);
  });

  it("with no wait, parks the item in review and returns awaiting_gates without polling (fix 6)", async () => {
    const { gh, sent } = fakeGh([[]]);
    const r = await finishRun({ ...base, gh, attempt: 1, pr: 5, waitMs: 0 });
    expect(r.next).toBe("awaiting_gates");
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("in_review");
    expect(files.has(`live/${RUN}.json`)).toBe(true);
    expect(JSON.parse(files.get(`handoff/${RUN}.json`)!)).toMatchObject({ pr: 5, attempt: 1, work_item: WI });
    expect(sent.some((x) => x.method === "READY")).toBe(false);
    const opened = JSON.parse(files.get(`runs/${RUN}.json`)!);
    expect(opened.outcome).toBe("draft_pr");
    expect(opened.pr).toBe(5);
    expect(opened.steps).toEqual([]);
    expect(opened.gates).toEqual([]);
    expect(opened.cost_usd).toBe(0);
  });

  it("when the gates have reported, the parked run is finished and the handoff is removed (fix 6)", async () => {
    const parked = fakeGh([[]]);
    await finishRun({ ...base, gh: parked.gh, attempt: 1, pr: 5, waitMs: 0 });
    const { gh, sent } = fakeGh([
      [
        { name: "factory/gate-static", status: "completed", conclusion: "success" },
        { name: "factory/gates", status: "completed", conclusion: "success" },
      ],
    ]);
    const r = await finishRun({ ...base, gh, attempt: 1, pr: 5, waitMs: 0 });
    expect(r.next).toBe("clear");
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("in_review");
    expect(files.has(`handoff/${RUN}.json`)).toBe(false);
    expect(files.has(`live/${RUN}.json`)).toBe(false);
    expect(sent.some((x) => x.method === "READY")).toBe(true);
    expect(JSON.parse(files.get(`runs/${RUN}.json`)!).gates.length).toBeGreaterThan(0);
  });

  it("a parked run whose live record was reaped keeps its start time, and counts the reproduce step once", async () => {
    files.set(`live/${RUN}.json`, JSON.stringify({ run: RUN, work_item: WI, started_at: "2026-11-20T00:00:00Z", actions_run: 42 }));
    files.set("steps/42/reproduce-1.json", JSON.stringify({ role: "reproduce", run_id: "42", attempt: 1, at: "2026-11-20T00:05:00Z", cost_usd: 0.014, duration_sec: 300 }));
    const triage = { role: "triage", model: "claude-haiku-5-5", exit: "ok" as const, duration_sec: 0, tokens: { in: 12, out: 3 }, cost_usd: 0.008, transcript: null };
    await finishRun({ ...base, gh: fakeGh([[]]).gh, attempt: 1, pr: 5, waitMs: 0, steps: [triage] });
    // The rollup, once the factory-run Actions run has completed.
    files.delete(`live/${RUN}.json`);
    const { gh } = fakeGh([[{ name: "factory/gate-static", status: "completed", conclusion: "success" }, { name: "factory/gates", status: "completed", conclusion: "success" }]]);
    await finishRun({ ...base, gh, attempt: 1, pr: 5, waitMs: 0 });
    const rec = JSON.parse(files.get(`runs/${RUN}.json`)!);
    expect(rec.started_at).toBe("2026-11-20T00:00:00Z");
    expect(rec.steps.map((s: { role: string }) => s.role)).toEqual(["reproduce"]);
    expect(rec.cost_usd).toBe(0.014);
  });

  it("a build that says there is nothing to change asks the person, and builds no further (#91)", async () => {
    files.set(`live/${RUN}.json`, JSON.stringify({ run: RUN, work_item: WI, started_at: "2026-11-20T00:00:00Z", actions_run: 42 }));
    files.set("step-errors/42-builder.json", JSON.stringify({ step: "builder", kind: "nothing", detail: "README.md has no such section." }));
    const { gh, sent, dispatched } = fakeGh([[]]);
    const r = await finishRun({ ...base, gh, attempt: 1, pr: null, buildResult: "success" });
    expect(r.next).toBe("nothing_to_change");
    expect(dispatched).toEqual([]);
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("needs_info");
    expect(JSON.parse(files.get(`runs/${RUN}.json`)!).outcome).toBe("no_action");
    expect(JSON.stringify(sent)).toContain("There was nothing to change");
  });

  it("waits for factory/gates, then clears: PR ready, labelled, item in review, live record gone", async () => {
    const { gh, sent } = fakeGh([
      [],
      [
        { name: "factory/gate-static", status: "completed", conclusion: "success" },
        { name: "factory/gates", status: "completed", conclusion: "success" },
      ],
    ]);
    const r = await finishRun({ ...base, gh, attempt: 1, pr: 5 });
    expect(r.next).toBe("clear");
    expect(sent.some((s) => s.method === "READY")).toBe(true);
    expect(sent.some((s) => s.path.endsWith("/issues/5/labels"))).toBe(true);
    const wi = JSON.parse(files.get(`work-items/${WI}.json`)!);
    expect(wi.status).toBe("in_review");
    expect(wi.pr).toBe(5);
    expect(files.has(`live/${RUN}.json`)).toBe(false);
  });

  it("writes the run's record, with each role's cost from its StepReport", async () => {
    const { gh } = fakeGh([[{ name: "factory/gate-static", status: "completed", conclusion: "success" }, { name: "factory/gates", status: "completed", conclusion: "success" }]]);
    const step = { role: "builder", model: "claude-opus-5", exit: "ok" as const, duration_sec: 600, tokens: { in: 1000, out: 200 }, cost_usd: 3.25, transcript: null };
    await finishRun({ ...base, gh, attempt: 1, pr: 5, steps: [step, { ...step, role: "spec", cost_usd: 1.5 }] });
    const rec = JSON.parse(files.get(`runs/${RUN}.json`)!);
    expect(rec.outcome).toBe("draft_pr");
    expect(rec.cost_usd).toBe(4.75);
    expect(rec.gates.map((g: { gate: string; result: string }) => `${g.gate}:${g.result}`)).toEqual(["static:pass", "verification:skipped"]);
  });

  it("on a failed gate under the cap, stores the failures and dispatches the next attempt on the same PR", async () => {
    const { gh, dispatched } = fakeGh([
      [
        { name: "factory/gate-static", status: "completed", conclusion: "failure", text: "lib/a.ts:3 no-unused-vars" },
        { name: "factory/gates", status: "completed", conclusion: "failure" },
      ],
    ]);
    const r = await finishRun({ ...base, gh, attempt: 1, pr: 5 });
    expect(r.next).toBe("retry");
    expect(dispatched).toEqual([{ work_item: WI, attempt: "2", pr_number: "5" }]);
    const failures = JSON.parse(files.get(gateFailuresPath(WI))!);
    expect(failures.items.map((i: { check: string }) => i.check)).toContain("factory/gate-static");
    expect(failures.items[0].text).toContain("no-unused-vars");
  });

  it("lists only checks that ended badly under what failed, never one that is still waiting", async () => {
    const { gh } = fakeGh([[
      { name: "factory/pr-report", status: "in_progress", conclusion: null },
      { name: "factory/gate-static", status: "completed", conclusion: "failure", text: "lib/a.ts:3 no-unused-vars" },
      { name: "factory/gates", status: "completed", conclusion: "failure" },
    ]]);
    await finishRun({ ...base, gh, attempt: 1, pr: 5 });
    const failures = JSON.parse(files.get(gateFailuresPath(WI))!);
    const named = failures.items.map((i: { check: string }) => i.check);
    expect(named).toContain("factory/gate-static");
    expect(named).not.toContain("factory/pr-report");
  });

  it("a retry pushes to the same PR on every attempt and never opens or closes another (fix 19)", async () => {
    const failing = [
      { name: "factory/gate-static", status: "completed", conclusion: "failure", text: "lib/a.ts:3 no-unused-vars" },
      { name: "factory/gates", status: "completed", conclusion: "failure" },
    ];
    const first = fakeGh([failing]);
    await finishRun({ ...base, gh: first.gh, attempt: 1, pr: 5 });
    // Attempt 2's builder pushed a new commit to the same PR.
    const second = fakeGh([failing], "def5678");
    await finishRun({ ...base, gh: second.gh, attempt: 2, pr: 5 });
    // Both retries name PR 5, so the builder pushes to it (pr_number != 0 is what turns on push-to-pull-request-branch).
    expect(first.dispatched).toEqual([{ work_item: WI, attempt: "2", pr_number: "5" }]);
    expect(second.dispatched).toEqual([{ work_item: WI, attempt: "3", pr_number: "5" }]);
    // The lifecycle itself opens no pull request and closes none while retrying.
    for (const calls of [first.sent, second.sent]) {
      expect(calls.filter((c) => c.method === "POST" && /\/pulls$/.test(c.path))).toEqual([]);
      expect(calls.filter((c) => c.method === "PATCH" && /\/pulls\/\d+$/.test(c.path) && JSON.stringify(c.body).includes("closed"))).toEqual([]);
    }
    expect(JSON.parse(files.get(`work-items/${WI}.json`) ?? "{}").pr ?? 5).toBe(5);
  });

  it("holds a change the sandbox could not judge: no rebuild, no escalation, verified again once the repair lands", async () => {
    files.set(`live/${RUN}.json`, JSON.stringify({ started_at: "2026-11-22T00:00:00.000Z" }));
    files.set("sandbox-reports/abc.json", JSON.stringify({ work_item: WI, reported_at: "2026-11-22T00:10:00.000Z", last_reported_at: "2026-11-22T00:10:00.000Z" }));
    const { gh, dispatched, sent } = fakeGh([[
      { name: "factory/gate-static", status: "completed", conclusion: "success" },
      { name: "factory/gates", status: "completed", conclusion: "failure" },
    ]]);
    const r = await finishRun({ ...base, gh, attempt: 3, pr: 5 });
    expect(r.next).toBe("wait_sandbox");
    expect(dispatched).toEqual([]);
    expect(sent.some((x) => x.path.endsWith("/issues/5/comments"))).toBe(false);
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("in_review");
    expect(files.has(gateFailuresPath(WI))).toBe(false);
  });

  it("still hands the builder what the verifier or judge rejected, even with a sandbox report open", async () => {
    files.set(`live/${RUN}.json`, JSON.stringify({ started_at: "2026-11-22T00:00:00.000Z" }));
    files.set("sandbox-reports/abc.json", JSON.stringify({ work_item: WI, reported_at: "2026-11-22T00:10:00.000Z", last_reported_at: "2026-11-22T00:10:00.000Z" }));
    files.set(`reports/${WI}/verifier.json`, JSON.stringify({ commit: "abc1234", role: "verifier", report: { problems: [{ what: "the panel stops short of the edge", blocks: true, next: "retry", observed: "15px short" }] } }));
    const { gh, dispatched } = fakeGh([[
      { name: "factory/gate-static", status: "completed", conclusion: "success" },
      { name: "factory/gates", status: "completed", conclusion: "failure" },
    ]]);
    expect((await finishRun({ ...base, gh, attempt: 1, pr: 5 })).next).toBe("retry");
    expect(dispatched).toHaveLength(1);
  });

  it("still retries a change whose own static gate failed, even with a sandbox report open", async () => {
    files.set(`live/${RUN}.json`, JSON.stringify({ started_at: "2026-11-22T00:00:00.000Z" }));
    files.set("sandbox-reports/abc.json", JSON.stringify({ work_item: WI, reported_at: "2026-11-22T00:10:00.000Z", last_reported_at: "2026-11-22T00:10:00.000Z" }));
    const { gh, dispatched } = fakeGh([[
      { name: "factory/gate-static", status: "completed", conclusion: "failure" },
      { name: "factory/gates", status: "completed", conclusion: "failure" },
    ]]);
    expect((await finishRun({ ...base, gh, attempt: 1, pr: 5 })).next).toBe("retry");
    expect(dispatched).toHaveLength(1);
  });

  it("still retries lines no test runs, even with a sandbox report open", async () => {
    files.set(`live/${RUN}.json`, JSON.stringify({ started_at: "2026-11-22T00:00:00.000Z" }));
    files.set("sandbox-reports/abc.json", JSON.stringify({ work_item: WI, reported_at: "2026-11-22T00:10:00.000Z", last_reported_at: "2026-11-22T00:10:00.000Z" }));
    const { gh, dispatched } = fakeGh([[
      { name: "factory/gate-static", status: "completed", conclusion: "success" },
      { name: "factory/gate-tests", status: "completed", conclusion: "success" },
      { name: "factory/gate-coverage", status: "completed", conclusion: "failure" },
      { name: "factory/gates", status: "completed", conclusion: "failure" },
    ]]);
    expect((await finishRun({ ...base, gh, attempt: 1, pr: 5 })).next).toBe("retry");
    expect(dispatched).toHaveLength(1);
  });

  it("does not hold on a report that was repaired, put to a person, or filed before this run", async () => {
    files.set(`live/${RUN}.json`, JSON.stringify({ started_at: "2026-11-22T00:00:00.000Z" }));
    files.set("sandbox-reports/a.json", JSON.stringify({ work_item: WI, reported_at: "2026-11-22T00:10:00.000Z", last_reported_at: "2026-11-22T00:10:00.000Z", landed_at: "2026-11-22T00:20:00.000Z" }));
    files.set("sandbox-reports/b.json", JSON.stringify({ work_item: WI, reported_at: "2026-11-22T00:10:00.000Z", escalated_at: "2026-11-22T00:30:00.000Z" }));
    files.set("sandbox-reports/c.json", JSON.stringify({ work_item: WI, reported_at: "2026-11-21T00:10:00.000Z", last_reported_at: "2026-11-21T00:10:00.000Z" }));
    const { gh } = fakeGh([[{ name: "factory/gate-static", status: "completed", conclusion: "failure" }, { name: "factory/gates", status: "completed", conclusion: "failure" }]]);
    expect((await finishRun({ ...base, gh, attempt: 3, pr: 5 })).next).toBe("escalate");
  });

  it("at the cap, escalates and says so on the PR", async () => {
    const { gh, sent, dispatched } = fakeGh([[{ name: "factory/gate-static", status: "completed", conclusion: "failure" }, { name: "factory/gates", status: "completed", conclusion: "failure" }]]);
    const r = await finishRun({ ...base, gh, attempt: 3, pr: 5 });
    expect(r.next).toBe("escalate");
    expect(dispatched).toEqual([]);
    expect(sent.some((s) => s.path.endsWith("/issues/5/comments"))).toBe(true);
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("escalated");
  });

  it("with no PR, retries the build, and at the cap tells the source issue", async () => {
    const a = fakeGh([]);
    expect((await finishRun({ ...base, gh: a.gh, attempt: 1, pr: null, buildResult: "failure" })).next).toBe("retry");
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    const b = fakeGh([]);
    expect((await finishRun({ ...base, gh: b.gh, attempt: 3, pr: null, buildResult: "failure" })).next).toBe("escalate");
    expect(b.sent.some((s) => s.path.endsWith("/issues/9/comments"))).toBe(true);
  });

  it("leaves the item in review when the gates never report in time", async () => {
    let t = 0;
    const { gh } = fakeGh([[]]);
    const r = await finishRun({ ...base, gh, attempt: 1, pr: 5, now: () => new Date(Date.parse("2026-11-20T01:00:00Z") + (t += 40_000)).toISOString() });
    expect(r.next).toBe("timed_out");
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("in_review");
  });
});

describe("reapStaleRuns", () => {
  const ghWithRun = (status: string) =>
    ({ repo: "o/r", get: async (p: string) => (p.includes("/actions/runs/") ? { status } : {}) }) as never;

  it("ends a cancelled run's live record and puts its item back in the queue", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify({ ...item("running"), runs: [RUN] }));
    files.set(`live/${RUN}.json`, JSON.stringify({ run: RUN, work_item: WI, started_at: "2026-11-20T00:00:00Z", actions_run: 42 }));
    const r = await reapStaleRuns(ghWithRun("completed"), "2026-11-20T00:10:00Z");
    expect(r.reaped).toEqual([{ run: RUN, work_item: WI, requeued: true }]);
    expect(files.has(`live/${RUN}.json`)).toBe(false);
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("queued");
  });

  it("leaves a run that is still going", async () => {
    files.set(`live/${RUN}.json`, JSON.stringify({ run: RUN, work_item: WI, started_at: "2026-11-20T00:00:00Z", actions_run: 42 }));
    expect((await reapStaleRuns(ghWithRun("in_progress"), "2026-11-20T00:10:00Z")).reaped).toEqual([]);
  });

  it("does not requeue an item a later run has taken", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify({ ...item("running"), runs: [RUN, "run_01M7XHGA7F5CNWC3BD3BSP0WZZ"] }));
    files.set(`live/${RUN}.json`, JSON.stringify({ run: RUN, work_item: WI, started_at: "2026-11-20T00:00:00Z", actions_run: 42 }));
    const r = await reapStaleRuns(ghWithRun("completed"), "2026-11-20T00:10:00Z");
    expect(r.reaped[0]?.requeued).toBe(false);
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("running");
  });

  it("presumes a record with no Actions run dead only after hours", async () => {
    files.set(`live/${RUN}.json`, JSON.stringify({ run: RUN, work_item: WI, started_at: "2026-11-20T00:00:00Z" }));
    expect((await reapStaleRuns(ghWithRun("completed"), "2026-11-20T01:00:00Z")).reaped).toEqual([]);
    expect((await reapStaleRuns(ghWithRun("completed"), "2026-11-20T07:00:00Z")).reaped).toHaveLength(1);
  });
});

describe("prClosed", () => {
  const cleared = async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify({ ...item("running"), runs: [RUN] }));
    files.set(`live/${RUN}.json`, "{}");
    const { gh } = fakeGh([[{ name: "factory/gates", status: "completed", conclusion: "success" }]]);
    await finishRun({ ...base, gh, attempt: 1, pr: 5 });
    return gh;
  };

  it("marks a merged PR's item merged, moves it to recent, and the run's outcome with it", async () => {
    // Nothing did this before: java-service and py-api PRs merged and their
    // items stayed in_review, so no metric ever counted a merge.
    const gh = await cleared();
    const r = await prClosed({ gh, pr: 5, merged: true, now: "2026-11-21T00:00:00Z" });
    expect(r.status).toBe("merged");
    const wi = JSON.parse(files.get(`work-items/${WI}.json`)!);
    expect(wi.status).toBe("merged");
    expect(wi.merged_at).toBe("2026-11-21T00:00:00Z");
    expect(JSON.parse(files.get(`runs/${RUN}.json`)!).outcome).toBe("merged");
    const ledger = JSON.parse(files.get("ledger.json")!);
    expect(ledger.open.some((o: { work_item: string }) => o.work_item === WI)).toBe(false);
    expect(ledger.recent).toContainEqual(expect.objectContaining({ work_item: WI, status: "merged", pr: 5 }));
  });

  it("marks an item rejected when its PR closes without merging", async () => {
    const gh = await cleared();
    await prClosed({ gh, pr: 5, merged: false, now: "2026-11-21T00:00:00Z" });
    const wi = JSON.parse(files.get(`work-items/${WI}.json`)!);
    expect(wi.status).toBe("rejected");
    expect(wi.closed_at).toBe("2026-11-21T00:00:00Z");
    expect(JSON.parse(files.get(`runs/${RUN}.json`)!).outcome).toBe("rejected");
  });

  it("never touches a run another item started, even when its own list names it (FEEDBACK_V3 16.1)", async () => {
    // Review-routed items listed the runs a finding came from in `runs`, so
    // merging the hardening PR marked the product request's open PR as merged.
    const OTHER = "run_01M7XHGA7F5CNWC3BD3BSP0WYZ";
    const gh = await cleared();
    const own = JSON.parse(files.get(`work-items/${WI}.json`)!);
    files.set(`work-items/${WI}.json`, JSON.stringify({ ...own, runs: [OTHER, RUN] }));
    files.set(`runs/${OTHER}.json`, JSON.stringify({ id: OTHER, work_item: "wi_01M7XHGA7F5CNWC3BD3BSP0WYY", outcome: "draft_pr", pr: 6 }));
    files.set(`runs/${RUN}.json`, JSON.stringify({ ...JSON.parse(files.get(`runs/${RUN}.json`)!), work_item: WI, outcome: "draft_pr" }));
    const r = await prClosed({ gh, pr: 5, merged: true, now: "2026-11-21T00:00:00Z" });
    expect(r.runsUpdated).toEqual([RUN]);
    expect(JSON.parse(files.get(`runs/${OTHER}.json`)!).outcome).toBe("draft_pr");
  });

  it("does nothing for a PR no work item owns", async () => {
    const { gh } = fakeGh([]);
    expect((await prClosed({ gh, pr: 99, merged: true, now: "2026-11-21T00:00:00Z" })).status).toBe("no_item");
  });
});

describe("dropItems", () => {
  it("rejects the item, cancels its live run, closes its PR and leaves the ledger", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify({ ...item("running"), runs: [RUN], pr: 5 }));
    files.set(`live/${RUN}.json`, JSON.stringify({ schema: "live/1", run: RUN, work_item: WI, pipeline: "product_work", step: "builder", attempt: 1, started_at: "2026-11-20T00:00:00Z", actions_run: 777 }));
    files.set("ledger.json", JSON.stringify({ schema: "ledger/1", updated_at: "2026-11-20T00:00:00Z", open: [{ work_item: WI, pipeline: "product_work", status: "running", pr: 5 }], recent: [], merge_queue: [] }));
    const { gh, sent } = fakeGh([]);
    const r = await dropItems({ gh, ids: [WI, "wi_01M7XHGA7F5CNWC3BD3BSP0WZZ"], why: "overlaps another item", now: "2026-11-21T00:00:00Z" });
    expect(r.dropped).toEqual([WI]);
    expect(r.skipped.map((s) => s.why)).toEqual(["not on the data ref"]);
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("rejected");
    expect(files.has(`live/${RUN}.json`)).toBe(false);
    expect(sent.some((s) => s.path.endsWith("/actions/runs/777/cancel"))).toBe(true);
    expect(sent.some((s) => s.method === "PATCH" && s.path.endsWith("/pulls/5"))).toBe(true);
    expect(JSON.parse(files.get("ledger.json")!).open).toEqual([]);
  });
});

describe("a conflict rebuild", () => {
  it("claims an item in review that has a PR, and nothing else", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify({ ...item("in_review"), pr: 33 }));
    const { gh } = fakeGh([]);
    expect((await startRun({ gh, workItem: WI, attempt: 1, escalate: false, firstStep: "builder", now: "2026-11-21T00:00:00Z", reason: "conflict" })).status).toBe("running");
    files.set(`work-items/${WI}.json`, JSON.stringify({ ...item("queued") }));
    expect((await startRun({ gh, workItem: WI, attempt: 1, escalate: false, firstStep: "builder", now: "2026-11-21T00:00:00Z", reason: "conflict" })).status).toBe("not_claimed");
  });

  it("stands down when the PR it was asked to rebuild has already been replaced", async () => {
    // ts-webapp: a second rebuild of #33 waited in the queue behind the first,
    // which opened #36; it then rebuilt #36, which did not conflict, as #40.
    files.set(`work-items/${WI}.json`, JSON.stringify({ ...item("in_review"), pr: 36 }));
    const { gh } = fakeGh([]);
    const r = await startRun({ gh, workItem: WI, attempt: 1, escalate: false, firstStep: "builder", now: "2026-11-21T00:00:00Z", reason: "conflict", pr: 33 });
    expect(r.status).toBe("not_claimed");
    expect(r.reason).toMatch(/moved on from #33 to #36/);
  });

  it("links the new PR, keeps the old one on the item, and closes it with a pointer", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify({ ...item("running"), runs: [RUN], pr: 33 }));
    files.set(`live/${RUN}.json`, "{}");
    const { gh, sent } = fakeGh([[{ name: "factory/gates", status: "completed", conclusion: "success" }]]);
    await finishRun({ ...base, gh, attempt: 1, pr: 36 });
    const wi = JSON.parse(files.get(`work-items/${WI}.json`)!);
    expect(wi.pr).toBe(36);
    expect(wi.previous_prs).toEqual([33]);
    expect(sent.some((s) => s.method === "PATCH" && s.path.endsWith("/pulls/33"))).toBe(true);
    // GitHub did not say #33 conflicts, so the note does not claim it did.
    const note = sent.find((s) => s.method === "POST" && s.path.endsWith("/issues/33/comments"));
    expect(JSON.stringify(note)).toContain("Continued as #36");
    expect(JSON.stringify(sent)).not.toContain("conflicted");
    // The old PR closing then leaves the item alone.
    expect((await prClosed({ gh, pr: 33, merged: false, now: "2026-11-21T00:00:00Z" })).status).toBe("no_item");
  });
});

describe("gateVerdicts and factory/policy", () => {
  const c = (name: string, conclusion: string | null, status = "completed") => ({ name, status, conclusion, title: null, summary: null, text: null });
  it("sends an undeclared test edit back to the builder, but not a wait for approval", () => {
    // ts-webapp#41 edited an existing test its spec did not declare: policy
    // failed, the gates passed, and the PR was cleared anyway.
    const pass = [c("factory/gate-static", "success"), c("factory/gate-tests", "success"), c("factory/gates", "success")];
    expect(gateVerdicts([...pass, c("factory/policy", "failure")]).staticGate).toBe("failed");
    expect(gateVerdicts([...pass, c("factory/policy", null, "in_progress")]).staticGate).toBe("passed");
  });
});

describe("clearHeldChange", () => {
  const seed = (status: string) => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item(status)));
    files.set("ledger.json", JSON.stringify({ schema: "ledger/1", updated_at: "2026-11-20T00:00:00Z", open: [{ work_item: WI, pipeline: "product_work", status, pr: 5 }], recent: [], merge_queue: [] }));
  };
  const gh = (verdict: string | null, labels: string[], draft = true) => {
    const sent: { method: string; path: string; body: unknown }[] = [];
    return {
      sent,
      gh: {
        repo: "o/r",
        pull: async () => ({ number: 5, draft, node_id: "PR_x", head: { sha: "abc1234" }, labels: labels.map((name) => ({ name })) }),
        get: async () => ({ check_runs: verdict === null ? [] : [{ name: "factory/gates", status: "completed", conclusion: verdict, output: { title: "t", summary: "s", text: null } }] }),
        send: async (method: string, path: string, body: unknown) => (sent.push({ method, path, body }), {}),
        markReady: async () => void sent.push({ method: "READY", path: "", body: null }),
      } as never,
    };
  };
  const now = () => "2026-11-22T01:00:00Z";

  it("marks a held draft ready, swaps its stopped labels for cleared, and records it in review", async () => {
    seed("escalated");
    const { gh: g, sent } = gh("success", ["factory:escalated", "factory:in-progress"]);
    const said = await clearHeldChange({ gh: g, pr: 5, now });
    expect(said).toContain("cleared");
    expect(sent.map((x) => `${x.method} ${x.path}`)).toEqual([
      "READY ",
      "DELETE repos/o/r/issues/5/labels/factory%3Aescalated",
      "DELETE repos/o/r/issues/5/labels/factory%3Ain-progress",
      "POST repos/o/r/issues/5/labels",
    ]);
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("in_review");
  });

  it("does nothing when the gates have not passed on the head", async () => {
    seed("in_review");
    for (const v of [null, "failure"]) {
      const { gh: g, sent } = gh(v, ["factory:in-progress"]);
      expect(await clearHeldChange({ gh: g, pr: 5, now })).toContain("have not passed");
      expect(sent).toEqual([]);
    }
  });

  it("leaves a change that is not held, or not a factory change, alone", async () => {
    seed("running");
    const a = gh("success", []);
    expect(await clearHeldChange({ gh: a.gh, pr: 5, now })).toContain("not stopped");
    expect(await clearHeldChange({ gh: a.gh, pr: 99, now })).toContain("not one the factory opened");
    expect(a.sent).toEqual([]);
  });

  it("is a no-op once the change is ready and already cleared", async () => {
    seed("in_review");
    const { gh: g, sent } = gh("success", ["factory:cleared"], false);
    expect(await clearHeldChange({ gh: g, pr: 5, now })).toContain("already cleared");
    expect(sent).toEqual([]);
  });
});

describe("live status", () => {
  it("moves forward to a later step file and does not move backward", async () => {
    expect(furthestLiveStep("product_work", "triage", ["builder"])).toBe("builder");
    expect(furthestLiveStep("product_work", "builder", ["spec"])).toBe("builder");
    expect(furthestLiveStep("hardening", "hardener", ["builder"])).toBe("builder");
    expect(furthestLiveStep("hardening", "builder", ["hardener"])).toBe("builder");

    files.set(`live/${RUN}.json`, JSON.stringify({
      schema: "live/1",
      run: RUN,
      work_item: WI,
      pipeline: "product_work",
      step: "triage",
      started_at: "2026-11-20T00:30:00Z",
    }));
    files.set(`steps/${RUN}/builder-1.json`, JSON.stringify({ role: "builder" }));
    expect(await advanceLiveFromSteps(fakeGh([]).gh, RUN)).toBe("builder");
    expect(JSON.parse(files.get(`live/${RUN}.json`)!).step).toBe("builder");
  });
});

describe("a step the settle command could not name or count", () => {
  // Just enough of the store for stepsFromRef: list a folder, read a file.
  const refStore = {
    data: {
      list: async (p: string) => [...files.keys()].filter((k) => k.startsWith(p)),
      readJson: async (p: string): Promise<unknown> => JSON.parse(files.get(p)!) as unknown,
    },
  } as never;
  const record = (extra: Record<string, unknown>) =>
    JSON.stringify({ role: "spec", run_id: "46540094554", attempt: 1, at: "2026-11-20T01:00:00Z", cost_usd: 5.4567, duration_sec: 623, ...extra });

  it("is read back with no model and no tokens, not 'unknown' and a pair of zeros", async () => {
    files.set("steps/46540094554/spec-1.json", record({}));
    const [step] = await stepsFromRef(refStore, "46540094554");
    expect(step).toBeDefined();
    expect("model" in step!).toBe(false);
    expect("tokens" in step!).toBe(false);
    expect(step!.cost_usd).toBe(5.4567);
  });

  it("keeps the model and tokens the agent job measured", async () => {
    files.set("steps/46540094554/spec-1.json", record({ model: "claude-opus-5", tokens: { in: 1200, out: 340 } }));
    const [step] = await stepsFromRef(refStore, "46540094554");
    expect(step).toMatchObject({ model: "claude-opus-5", tokens: { in: 1200, out: 340 } });
  });

  it("makes a run record the schema accepts, with the model and tokens left out", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    files.set(`live/${RUN}.json`, "{}");
    files.set(`steps/${RUN}/spec-1.json`, record({ run_id: RUN }));
    const { gh } = fakeGh([[{ name: "factory/gate-static", status: "completed", conclusion: "success" }, { name: "factory/gates", status: "completed", conclusion: "success" }]]);
    await finishRun({ ...base, gh, attempt: 1, pr: 5 });
    const rec = JSON.parse(files.get(`runs/${RUN}.json`)!);
    expect(rec.steps).toHaveLength(1);
    expect(rec.steps[0].role).toBe("spec");
    expect(rec.steps[0]).not.toHaveProperty("model");
    expect(rec.steps[0]).not.toHaveProperty("tokens");
    expect(rec.cost_usd).toBe(5.4567);
  });
});

describe("what a run record carries", () => {
  const step = (role: string, cost: number, extra: Record<string, unknown> = {}) => ({ role, exit: "ok" as const, duration_sec: 10, cost_usd: cost, transcript: null, ...extra });

  it("files the host jobs and retries under their roles, adds a role's reports, and keeps what it does not know", () => {
    const out = stepsForRecord([step("build-host", 1), step("builder", 0.5), step("agent-verification-host", 2), step("briefer", 0.25), step("briefer-retry-2", 0.25), step("reproduce", 0.1), step("nonsense", 9)]);
    expect(out.map((s) => s.role).sort()).toEqual(["briefer", "builder", "other", "reproduce", "verifier"]);
    expect(out.find((s) => s.role === "builder")).toMatchObject({ cost_usd: 1.5, duration_sec: 20 });
    expect(out.find((s) => s.role === "briefer")).toMatchObject({ cost_usd: 0.5 });
    expect(measuredCost(out)).toBeCloseTo(13.1, 4);
  });

  it("keeps each attempt of a step on its own line", () => {
    expect(stepsForRecord([step("verifier", 1), step("builder", 1), step("spec", 1), step("reproduce", 1)]).map((s) => s.role)).toEqual(["reproduce", "spec", "builder", "verifier"]);
    const out = stepsForRecord([step("build", 1, { attempt: 1 }), step("build", 2, { attempt: 2 })]);
    expect(out.map((s) => [s.attempt, s.cost_usd])).toEqual([[1, 1], [2, 2]]);
  });

  it("adds tokens only when both reports counted them, and keeps a model only when one was recorded", () => {
    const [both] = stepsForRecord([step("builder", 1, { tokens: { in: 5, out: 2 }, model: "m" }), step("build-host", 1, { tokens: { in: 1, out: 1 } })]);
    expect(both).toMatchObject({ tokens: { in: 6, out: 3 }, model: "m" });
    const [one] = stepsForRecord([step("builder", 1, { tokens: { in: 5, out: 2 } }), step("build-host", 1)]);
    expect("tokens" in one!).toBe(false);
    expect("model" in one!).toBe(false);
  });

  it("totals the dollars measured, and keeps a higher figure the live file already had", () => {
    expect(measuredCost([step("a", 0.1), step("b", 0.2)])).toBe(0.3);
    expect(measuredCost([step("a", 0.1)], 0.5)).toBe(0.5);
    expect(measuredCost([])).toBe(0);
  });

  it("opens a run with the time it took and what the steps cost, not zeros", () => {
    const r = openedRunRecord({ runId: RUN, workItem: WI, pipeline: "product_work", pr: 5, startedAt: "2026-11-20T00:00:00Z", endedAt: "2026-11-20T00:10:00Z", steps: [step("builder", 1.25)] }) as { duration_sec: number; cost_usd: number; steps: unknown[] };
    expect(r.duration_sec).toBe(600);
    expect(r.cost_usd).toBe(1.25);
    expect(r.steps).toHaveLength(1);
  });

  it("finds steps settled under the Actions run id the live file names", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    files.set(`live/${RUN}.json`, JSON.stringify({ started_at: "2026-11-20T00:00:00Z", actions_run: 777 }));
    files.set("steps/777/build-host-1.json", JSON.stringify({ role: "build-host", run_id: "777", attempt: 1, at: "2026-11-20T00:30:00Z", cost_usd: 2.5, duration_sec: 300 }));
    const { gh } = fakeGh([[{ name: "factory/gate-static", status: "completed", conclusion: "success" }, { name: "factory/gates", status: "completed", conclusion: "success" }]]);
    await finishRun({ ...base, gh, attempt: 1, pr: 5 });
    const rec = JSON.parse(files.get(`runs/${RUN}.json`)!);
    expect(rec.steps.map((s: { role: string }) => s.role)).toEqual(["builder"]);
    expect(rec.cost_usd).toBe(2.5);
  });
});
describe("what a stop says", () => {
  it("names the factory's own failures, and not a request that merely mentions the same things", async () => {
    const { factoryFault } = await import("../src/commands/run-lifecycle.js");
    for (const fault of [
      "GitHub request failed: POST /repos/o/r/pulls",
      "the builder agent could not finish: the bsf CLI is not installed in this runner and WORK_ITEM is unset",
      "the spec agent could not finish: it was missing bsf: no such tool",
      "Resource not accessible by integration",
      "the API answered HTTP 429",
      "the installation token expired",
      "this is the factory's problem, not the change's",
    ])
      expect(factoryFault(fault), fault).toBe(true);
    for (const theirs of [
      "the request asks for token handling but does not say which tokens",
      "should the Docker runner be part of the export?",
      "the price is 500 dollars and the page shows 403 items",
      "the build made no PR (failure) on attempt 3 of 3",
    ])
      expect(factoryFault(theirs), theirs).toBe(false);
  });

  it("heads the status comment with the real reason", async () => {
    const { roundHeadline } = await import("../src/commands/run-lifecycle.js");
    expect(roundHeadline({ next: "clear", reason: "", pr: 4, attempt: 1 })).toBe("PR #4 is ready for review");
    expect(roundHeadline({ next: "escalate", reason: "the build made no PR (failure)", pr: null, attempt: 3 })).toBe("Stopped: the build made no PR (failure)");
    expect(roundHeadline({ next: "escalate", reason: "GitHub request failed: 502", pr: null, attempt: 1 })).toContain("not something you need to answer");
  });

  it("writes the headline to one status comment, updating it in place", async () => {
    const { setStatus, STATUS_MARK } = await import("../src/commands/live.js");
    const comments: { id: number; body: string }[] = [];
    const gh = {
      repo: "o/r",
      get: async <T,>() => comments as unknown as T,
      send: async <T,>(method: "POST" | "PATCH", _path: string, body: unknown) => {
        const text = (body as { body: string }).body;
        if (method === "POST") comments.push({ id: 1, body: text });
        else comments[0]!.body = text;
        return {} as T;
      },
    };
    await setStatus(gh, 3, "wi_1", "Trying again", new Date("2026-12-04T12:00:00Z"));
    await setStatus(gh, 3, "wi_1", "Stopped: x", new Date("2026-12-04T12:05:00Z"));
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body.startsWith(STATUS_MARK("wi_1"))).toBe(true);
    expect(comments[0]!.body).toContain("**Now:** Stopped: x");
  });
});

describe("what holds an item (an answer must never be stranded)", () => {
  const NOW = "2026-11-20T01:00:00Z";
  function actions(runs: { id: number; status: string; display_title: string }[]) {
    return {
      repo: "o/r",
      get: async (path: string) => {
        const status = /status=(\w+)/.exec(path)?.[1];
        if (status !== undefined) return { workflow_runs: runs.filter((r) => r.status === status) };
        const id = Number(/runs\/(\d+)$/.exec(path)?.[1]);
        return { status: runs.find((r) => r.id === id)?.status ?? "completed" };
      },
    } as never;
  }
  const going = [{ id: 77, status: "in_progress", display_title: `factory run ${WI}` }];

  it("a run still working holds it", async () => {
    const { itemsWithLiveRuns } = await import("../src/commands/run-lifecycle.js");
    files.set(`live/${RUN}.json`, JSON.stringify({ work_item: WI, actions_run: 77, started_at: NOW }));
    expect([...(await itemsWithLiveRuns(actions(going), NOW))]).toEqual([WI]);
  });

  it("a run in teardown, which has released it, does not", async () => {
    const { endLive, itemsWithLiveRuns } = await import("../src/commands/run-lifecycle.js");
    const released = endLive(RUN, WI, 77, NOW).find((c) => c.content !== null)!;
    files.set(released.path, released.content!);
    expect((await itemsWithLiveRuns(actions(going), NOW)).size).toBe(0);
  });

  it("the rollup inside a run does not count its own run", async () => {
    const { itemsWithLiveRuns } = await import("../src/commands/run-lifecycle.js");
    files.set(`live/${RUN}.json`, JSON.stringify({ work_item: WI, actions_run: 77, started_at: NOW }));
    expect((await itemsWithLiveRuns(actions(going), NOW, { selfRun: 77 })).size).toBe(0);
  });

  it("a dispatched run that has not started yet holds it, so it is not dispatched twice", async () => {
    const { itemsWithLiveRuns } = await import("../src/commands/run-lifecycle.js");
    expect([...(await itemsWithLiveRuns(actions([{ id: 78, status: "queued", display_title: `factory run ${WI}` }]), NOW))]).toEqual([WI]);
  });
});

describe("a run whose finishing step met a spent rate limit", () => {
  const body = "<!-- gh-aw-agentic-workflow: Builder, engine: claude, id: 42, workflow_id: factory-role-builder, run: u -->";
  const passed = [{ name: "factory/gates", status: "completed", conclusion: "success" }];
  const world = (checks: typeof passed) => {
    const w = fakeGh([checks]);
    const gh = w.gh as unknown as { get: (p: string) => Promise<unknown>; markReady: () => Promise<void> };
    const inner = gh.get;
    gh.get = async (path: string) => {
      if (path.endsWith("/actions/runs/42")) return { status: "completed" };
      if (path.includes("/actions/runs/42/jobs")) return { jobs: [{ name: "build / agent", conclusion: "success" }] };
      if (path.includes("/pulls?state=open")) return [{ number: 5, body, user: { type: "Bot" }, head: { ref: "factory/feat/x", repo: { full_name: "o/r" } } }];
      return inner(path);
    };
    return { ...w, raw: gh };
  };
  const later = (gh: never, published: number[]) =>
    finishStalledRuns({ gh, now: () => "2026-11-20T02:00:00Z", maxAttempts: 3, publish: async (_w, pr) => void published.push(pr) });
  beforeEach(() => {
    files.set(`work-items/${WI}.json`, JSON.stringify({ ...item("running"), runs: [RUN] }));
    files.set(`live/${RUN}.json`, JSON.stringify({ run: RUN, work_item: WI, started_at: "2026-11-20T00:00:00Z", attempt: 1, actions_run: 42 }));
  });

  it("is finished later: the report published, the PR ready, the run recorded", async () => {
    const w = world(passed);
    const published: number[] = [];
    const done = await later(w.gh, published);
    expect(done).toEqual([{ run: RUN, work_item: WI, next: "clear", pr: 5 }]);
    expect(published).toEqual([5]);
    expect(w.sent.some((s) => s.method === "READY")).toBe(true);
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!)).toMatchObject({ status: "in_review", pr: 5 });
    expect(files.has(`runs/${RUN}.json`)).toBe(true);
    expect(files.has(`live/${RUN}.json`)).toBe(false);
    await expect(later(w.gh, published)).resolves.toEqual([]);
  });

  it("is handed to the gates when they have not reported", async () => {
    const w = world([]);
    await later(w.gh, []);
    expect(files.has(`handoff/${RUN}.json`)).toBe(true);
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("in_review");
  });

  it("stays unfinished while GitHub still refuses, and is never recorded as cleared behind a draft", async () => {
    const w = world(passed);
    const ready = w.raw.markReady;
    w.raw.markReady = async () => {
      throw new Error("gh: API rate limit exceeded");
    };
    await expect(later(w.gh, [])).resolves.toEqual([]);
    expect(files.has(`live/${RUN}.json`)).toBe(true);
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("running");
    // The reaper does not throw it away and build it again meanwhile.
    await expect(reapStaleRuns(w.gh, "2026-11-20T02:00:00Z")).resolves.toEqual({ reaped: [] });
    w.raw.markReady = ready;
    await expect(later(w.gh, [])).resolves.toHaveLength(1);
  });

  it("makes a retry's dispatch again when GitHub refused it", async () => {
    const w = world([
      { name: "factory/gate-static", status: "completed", conclusion: "failure" },
      { name: "factory/gates", status: "completed", conclusion: "failure" },
    ]);
    const gh = w.raw as unknown as { dispatchWorkflow: (...a: unknown[]) => Promise<void> };
    const dispatch = gh.dispatchWorkflow;
    gh.dispatchWorkflow = async () => {
      throw new Error("gh: API rate limit exceeded");
    };
    files.set(`live/${RUN}.json`, JSON.stringify({ schema: "live/1", run: RUN, work_item: WI, pipeline: "product_work", step: "gate", started_at: "2026-11-20T00:00:00Z", attempt: 1, actions_run: 42 }));
    await expect(later(w.gh, [])).resolves.toEqual([]);
    expect(files.has(`live/${RUN}.json`)).toBe(true);
    gh.dispatchWorkflow = dispatch;
    const much = await finishStalledRuns({ gh: w.gh, now: () => "2026-11-20T03:00:00Z", maxAttempts: 3 });
    expect(much).toEqual([{ run: RUN, work_item: WI, next: "retry", pr: 5 }]);
    expect(w.dispatched).toHaveLength(1);
    expect(files.has(`live/${RUN}.json`)).toBe(false);
  });
});

describe("a run that opened no pull request and never wrote its record", () => {
  const world = (jobs: { name: string; conclusion: string }[]) => {
    const w = fakeGh([[]]);
    const gh = w.gh as unknown as { get: (p: string) => Promise<unknown> };
    const inner = gh.get;
    gh.get = async (path: string) => {
      if (path.endsWith("/actions/runs/42")) return { status: "completed" };
      if (path.includes("/actions/runs/42/jobs")) return { jobs };
      if (path.includes("/pulls?state=open")) return [];
      return inner(path);
    };
    return w;
  };
  beforeEach(() => {
    files.set(`work-items/${WI}.json`, JSON.stringify({ ...item("running"), runs: [RUN] }));
    files.set(`live/${RUN}.json`, JSON.stringify({ run: RUN, work_item: WI, started_at: "2026-11-20T00:00:00Z", attempt: 1, actions_run: 42 }));
    files.set("steps/42/spec-1.json", JSON.stringify({ role: "spec", run_id: "42", attempt: 1, at: "2026-11-20T00:10:00Z", cost_usd: 0.22, duration_sec: 60 }));
  });

  it("is finished late when its finishing step is what failed", async () => {
    const w = world([{ name: "spec / agent", conclusion: "failure" }, { name: "build", conclusion: "skipped" }, { name: "after-gates", conclusion: "failure" }]);
    await expect(reapStaleRuns(w.gh, "2026-11-20T01:00:00Z")).resolves.toEqual({ reaped: [] });
    const done = await finishStalledRuns({ gh: w.gh, now: () => "2026-11-20T01:00:00Z", maxAttempts: 3 });
    expect(done).toEqual([{ run: RUN, work_item: WI, next: "requeued", pr: null }]);
    expect(JSON.parse(files.get(`runs/${RUN}.json`)!)).toMatchObject({ cost_usd: 0.22 });
    expect(files.has(`live/${RUN}.json`)).toBe(false);
  });

  it("is recorded by the reaper when the run was lost some other way", async () => {
    const w = world([{ name: "spec / agent", conclusion: "cancelled" }, { name: "after-gates", conclusion: "cancelled" }]);
    await expect(finishStalledRuns({ gh: w.gh, now: () => "2026-11-20T01:00:00Z", maxAttempts: 3 })).resolves.toEqual([]);
    await reapStaleRuns(w.gh, "2026-11-20T01:00:00Z");
    expect(JSON.parse(files.get(`runs/${RUN}.json`)!)).toMatchObject({ outcome: "failed", cost_usd: 0.22 });
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("queued");
  });
});

describe("the record of a finished request", () => {
  const green = (name: string) => ({ name, status: "completed", conclusion: "success" });
  /** The gates as GitHub holds them: the agent gate has no check of its own. */
  function gated(summary: string, conclusion: string) {
    const f = fakeGh([[]]);
    const gh = f.gh as unknown as { get: (p: string) => Promise<unknown> };
    const plain = gh.get;
    gh.get = async (path: string) => {
      if (!path.includes("/check-runs")) return plain(path);
      return {
        check_runs: [
          ...["factory/gate-static", "factory/gate-tests", "factory/gate-coverage"].map((n) => ({ ...green(n), output: {} })),
          { name: "factory/gates", status: "completed", conclusion, output: { summary } },
        ],
      };
    };
    return f.gh;
  }
  const record = () => JSON.parse(files.get(`runs/${RUN}.json`)!) as { gates: { gate: string; result: string; failures?: { rule: string; message: string }[] }[]; activity?: string[]; conversation?: unknown; cost_usd: number };

  beforeEach(() => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    files.set(`live/${RUN}.json`, "{}");
  });

  it("holds every planned gate with its real result: a verifier that could not verify is a failed agent gate", async () => {
    files.set(
      `reports/${WI}/verifier.json`,
      JSON.stringify({ commit: "abc1234", report: { verdict: "could_not_verify", findings: [] } }),
    );
    await finishRun({ ...base, gh: gated("static: planned, success\nverification: planned, success\nagent: planned, failure \u2014 FAILED", "failure"), attempt: 1, pr: 5, waitMs: 0 });
    expect(record().gates.map((g) => `${g.gate}:${g.result}`)).toEqual(["static:pass", "verification:pass", "agent:fail"]);
    expect(record().gates[2]!.failures![0]!.message).toMatch(/could not|no verdict/);
  });

  it("lists no agent gate when none was planned, and a pass when the verifier passed", async () => {
    await finishRun({ ...base, gh: gated("static: planned, success\nverification: planned, success\nagent: not planned, skipped", "success"), attempt: 1, pr: 5, waitMs: 0 });
    expect(record().gates.map((g) => g.gate)).toEqual(["static", "verification"]);
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    await finishRun({ ...base, gh: gated("static: planned, success\nverification: planned, success\nagent: planned, success", "success"), attempt: 1, pr: 5, waitMs: 0 });
    expect(record().gates.map((g) => `${g.gate}:${g.result}`)).toEqual(["static:pass", "verification:pass", "agent:pass"]);
  });

  it("names the conversation's own run, what it cost and what it showed, without counting the spend twice", async () => {
    const { runId } = await import("../src/lib/ids.js");
    const talk = runId(Date.parse("2026-11-19T23:59:59Z"));
    const other = runId(Date.parse("2026-11-20T00:10:00Z"));
    const run = (id: string, wi: string) => JSON.stringify({ id, work_item: wi, cost_usd: 0.0027, duration_sec: 219, activity: [`activity/${id}/talk-1.json`], steps: [{ role: "talk" }] });
    files.set(`runs/${talk}.json`, run(talk, WI));
    files.set(`runs/${other}.json`, run(other, "wi_01M7XHGA7F5CNWC3BD3BSP0WYZ"));
    files.set(`live/${RUN}.json`, JSON.stringify({ run: RUN, work_item: WI, started_at: "2026-11-20T00:30:00Z", actions_run: 42 }));
    files.set("activity/42/builder-1.json", "{}");
    await finishRun({ ...base, gh: gated("static: planned, success", "success"), attempt: 1, pr: 5, waitMs: 0 });
    expect(record().conversation).toEqual({ runs: [talk], cost_usd: 0.0027, duration_sec: 219 });
    expect(record().activity).toEqual([`activity/42/builder-1.json`, `activity/${talk}/talk-1.json`].sort());
    expect(record().cost_usd).toBe(0);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

/**
 * The verification loop: a change whose verification failed is sent back to
 * the builder, with the verifier's findings, without a person asking.
 *
 * These replay what PR #72 on vibecoding-for-marketing did: its gates failed
 * on the verifier's verdict, and nothing retried it, because the job that
 * decides what a failed gate means was written to skip a failed gate.
 */

// An in-memory data ref, as in run-lifecycle.test.ts.
const files = new Map<string, string>();
vi.mock("../src/lib/store.js", async (orig) => {
  const real = await orig<typeof import("../src/lib/store.js")>();
  class FactoryStore {
    data = {
      updateJson: async (p: string, step: (c: unknown) => { next: unknown; result: unknown }) => {
        const r = step(files.has(p) ? JSON.parse(files.get(p)!) : null);
        if (r.next !== null) files.set(p, JSON.stringify(r.next));
        return r.result;
      },
      read: async (p: string) => files.get(p) ?? null,
      readJson: async (p: string) => (files.has(p) ? (JSON.parse(files.get(p)!) as unknown) : null),
      list: async (prefix: string) => [...files.keys()].filter((k) => k.startsWith(prefix)),
    };
    async get<T>(p: string): Promise<T | null> {
      const t = files.get(p);
      return t === undefined ? null : (JSON.parse(t) as T);
    }
    async ledger(now: string) {
      return (await this.get(real.LEDGER)) ?? real.emptyLedger(now);
    }
    async put(changes: { path: string; content: string | null }[]) {
      for (const c of changes) {
        if (c.content === null) files.delete(c.path);
        else {
          const schema = real.schemaFor(c.path);
          if (schema !== null) (await import("../src/lib/schema.js")).assertValid(schema, JSON.parse(c.content));
          files.set(c.path, c.content);
        }
      }
      return "sha";
    }
  }
  return { ...real, FactoryStore };
});

const { finishRun, retryReviewedItem, retryComment, agentOnlyFailure, stepsFromRef, requireAgent, provenBuildResult } = await import("../src/commands/run-lifecycle.js");
const { agentGate, agentVerifiedOn, failureKind, verifierOutcome, rerunFailedGates } = await import("../src/commands/verdict.js");
const { summarizeGates } = await import("../src/commands/gates-run.js");

const WI = "wi_01M8QD92ZM795J8VMCTRKH4ZJJ";
const RUN = "run_01M8QD92ZM795J8VMCTRKH4ZJK";
const HEAD = "abc1234def5678";

const item = (status: string, extra: Record<string, unknown> = {}) => ({
  schema: "work-item/1",
  id: WI,
  created_at: "2026-12-01T00:00:00Z",
  source: { kind: "issue", ref: "#9", actor: "someone" },
  trigger_class: "request",
  pipeline: "product_work",
  title: "Loading skeletons",
  body: "",
  priority: "normal",
  fingerprint: `sha256:${"a".repeat(64)}`,
  status,
  runs: [RUN],
  pr: 5,
  ...extra,
});

type Check = { name: string; status: string; conclusion: string | null; summary?: string };
const gatesFailed: Check[] = [
  { name: "factory/gate-static", status: "completed", conclusion: "success" },
  { name: "factory/gate-tests", status: "completed", conclusion: "success" },
  { name: "factory/gates", status: "completed", conclusion: "failure", summary: "agent: planned, failure — FAILED" },
];
const gatesPassed: Check[] = gatesFailed.map((c) => (c.name === "factory/gates" ? { ...c, conclusion: "success" } : c));

/** A fake GitHub that records what was sent and which workflows were dispatched. */
function fakeGh(checks: Check[]) {
  const sent: { method: string; path: string; body: { body?: string } }[] = [];
  const dispatched: { workflow: string; inputs: Record<string, string> }[] = [];
  const gh = {
    repo: "o/r",
    pull: async () => ({ number: 5, draft: true, node_id: "PR_x", labels: [], head: { sha: HEAD } }),
    get: async (path: string) => {
      if (path.includes("/check-runs")) return { check_runs: checks.map((c) => ({ ...c, output: { title: c.name, summary: c.summary ?? "s", text: null } })) };
      throw new Error(`unexpected GET ${path}`);
    },
    send: async (method: string, path: string, body: { body?: string }) => {
      sent.push({ method, path, body });
      return {};
    },
    markReady: async () => undefined,
    dispatchWorkflow: async (workflow: string, _ref: unknown, inputs: Record<string, string>) => {
      dispatched.push({ workflow, inputs });
    },
  };
  return { gh: gh as never, sent, dispatched };
}

/** What the verifier stored for PR #72: a rejection with a measurement as evidence. */
function storeVerifierReport(over: { commit?: string } = {}): void {
  files.set(
    `reports/${WI}/verifier.json`,
    JSON.stringify({
      role: "verifier",
      attempt: 1,
      commit: over.commit ?? HEAD,
      report: {
        schema: "pr-report/2",
        summary: ["Three routes fail."],
        // Code decides from the problems here; there is no verdict word in a report.
        problems: [
          {
            what: "Loading state shows a skeleton header",
            where: "/analytics",
            expected: "The header placeholder is visible while data loads",
            observed: "The three header placeholders measure 0 px wide",
            files: ["analytics-header-probe.json", "analytics-loading.png"],
            blocks: true,
            next: "retry",
          },
        ],
        blocks: [],
      },
      media_commit: "mediasha",
      media_prefix: "reports/2026-12-01/wi/verifier-1",
      inline: { "analytics-header-probe.json": '{"width":0}' },
      problems: [],
      stored_at: "2026-12-01T00:43:00Z",
    }),
  );
}

const base = { workItem: WI, runId: RUN, maxAttempts: 3, buildResult: "success", now: () => "2026-12-01T01:00:00Z", waitMs: 60_000, pollMs: 1, sleep: async () => undefined };

beforeEach(() => {
  files.clear();
});

describe("factory-gates: decide runs when the gates failed", () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const text = readFileSync(join(dir, "..", "..", "templates", "workflows", "factory-gates.yml"), "utf8");
  const decide = (parseYaml(text) as { jobs: Record<string, { if?: string; needs?: string[] }> }).jobs["decide"]!;

  it("is not conditioned on `record` having succeeded, which is how a failed verification waited for a person", () => {
    // `record` exits 1 when a gate fails. A condition of `== 'success'` skipped
    // the one job that retries, for the one verdict it exists to handle.
    expect(decide.if).not.toMatch(/needs\.record\.result == 'success'\s*&&/);
    expect(decide.if).toContain("needs.record.result == 'failure'");
    expect(decide.if).toContain("needs.record.result == 'success'");
  });

  it("still does not run when nothing was judged or the run was cancelled", () => {
    expect(decide.if).not.toContain("!= 'cancelled'");
    expect(decide.if).not.toContain("'skipped'");
  });

  it("verifies a commit whose tests already passed, without running them again", () => {
    for (const id of ["agent-verification", "agent-verification-host"]) {
      const job = (parseYaml(text) as { jobs: Record<string, { if: string }> }).jobs[id]!;
      expect(job.if).toContain("needs.verification.result == 'skipped' && needs.plan.outputs.tests != 'true'");
      expect(job.if).toContain("!cancelled()");
    }
  });

  it("goes past a role in factory-run only when its agent ran", () => {
    const run = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../templates/workflows/factory-run.yml"), "utf8");
    const jobs = (parseYaml(run) as { jobs: Record<string, { if: string; steps?: { run?: string }[] }> }).jobs;
    for (const [id, role] of [["triaged", "triage"], ["reproduced", "reproduce"], ["hardened", "hardener"], ["specced", "spec"]] as const) {
      expect(jobs[id]!.steps!.some((s) => s.run === `bsf run status "$WORK_ITEM" --ran ${role}`)).toBe(true);
    }
    expect(jobs["spec"]!.if).toContain("needs.hardened.outputs.proceed == 'true'");
    for (const id of ["build", "build-host"]) {
      expect(jobs[id]!.if).toContain("needs.specced.outputs.proceed == 'true'");
      expect(jobs[id]!.if).not.toContain("needs.spec.result == 'success'");
    }
  });

  it("records the verdict the verifier stated, not only how its job ended", () => {
    expect(text).toContain('--work-item "$WORK_ITEM"');
  });
});

describe("agentGate", () => {
  const outcome = (verdict: "pass" | "fail" | "could_not_verify" | null) => ({ verdict, findings: verdict === "fail" ? [{ check: "c", expected: "e", observed: "o" }] : [], stored: null });

  it("fails the gate when the verifier's job ended well but its report says fail", () => {
    const g = agentGate("success", outcome("fail"));
    expect(g.result).toBe("failure");
    expect(g.note).toContain("rejected it (1 finding)");
  });

  it("says the acceptance judge said no, not the verifier, when only the judge did", () => {
    const acceptance = { status: "judged" as const, commit: "c", attempt: 1, result: { schema: "acceptance/1" as const, commit: "c", attempt: 1, surfaces: [{ surface: "web", kind: "web_page", accept: false, problems: [] }] } };
    const g = agentGate("success", { verdict: "fail", findings: [], stored: null, acceptance } as never);
    expect(g.result).toBe("failure");
    expect(g.note).toContain("the acceptance judge");
    expect(g.note).not.toContain("the verifier");
  });

  it("does not count a verifier that could not run its checks as a pass", () => {
    expect(agentGate("success", outcome("could_not_verify")).result).toBe("failure");
  });

  it("passes only on the verifier's own pass", () => {
    expect(agentGate("success", outcome("pass"))).toEqual({ result: "success", note: "agent: the verifier passed this commit" });
  });

  // The agent job refused by a budget guardrail left the caller job a success.
  it("fails a job that ended well with no verdict: the agent was refused, skipped or crashed", () => {
    const g = agentGate("success", outcome(null));
    expect(g.result).toBe("failure");
    expect(g.note).toContain("could not verify");
    expect(summarizeGates({ planned: { static: true, formal: true, verification: true, agent: true }, results: { static: "success", formal: "success", verification: "success", agent: g.result } }).conclusion).toBe("failure");
  });

  it("never turns a failed job into a pass", () => {
    expect(agentGate("failure", outcome("pass")).result).toBe("failure");
  });
});

describe("agentVerifiedOn", () => {
  const gates = (id: number, ...lines: string[]) => ({ id, name: "factory/gates", output: { summary: lines.join("\n") } });
  const passed = ["agent: planned, success", "agent: the verifier passed this commit"];

  it("is true only when the newest run that planned the verifier has its pass", () => {
    expect(agentVerifiedOn([gates(1, ...passed)])).toBe(true);
    expect(agentVerifiedOn([gates(1, ...passed), gates(2, "agent: not planned, skipped")])).toBe(true);
    expect(agentVerifiedOn([gates(1, ...passed), gates(2, "agent: planned, failure \u2014 FAILED")])).toBe(false);
  });

  it("is false with passed tests, no verifier run, or a success recorded without a verdict", () => {
    expect(agentVerifiedOn([{ id: 1, name: "factory/gate-tests", output: { summary: "ok" } }])).toBe(false);
    expect(agentVerifiedOn([gates(1, "agent: not planned, skipped")])).toBe(false);
    expect(agentVerifiedOn([gates(1, "agent: planned, success")])).toBe(false);
  });
});

describe("a role whose agent was refused", () => {
  const jobs = (...j: [string, string][]) => ({ repo: "o/r", get: async () => ({ jobs: j.map(([name, conclusion]) => ({ name, conclusion })) }) }) as never;

  it("is not proven by its caller job", async () => {
    expect(await requireAgent({ gh: jobs(["spec / activation", "success"], ["spec / agent", "skipped"]), runId: "7", step: "spec", now: "2026-12-01T00:00:00Z" })).toBe(false);
    expect(JSON.parse(files.get("step-errors/7-spec.json")!)).toMatchObject({ kind: "incomplete" });
    expect(await requireAgent({ gh: jobs(["spec / agent", "success"]), runId: "8", step: "spec", now: "2026-12-01T00:00:00Z" })).toBe(true);
  });

  it("makes a successful build a refused one", async () => {
    const at = "2026-12-01T00:00:00Z";
    expect(await provenBuildResult({ gh: jobs(["build / agent", "skipped"]), runId: "7", claimed: "success", now: at })).toBe("refused");
    expect(await provenBuildResult({ gh: jobs(["build-host / agent", "success"]), runId: "7", claimed: "success", now: at })).toBe("success");
    expect(await provenBuildResult({ gh: jobs(), runId: "7", claimed: "failure", now: at })).toBe("failure");
  });

  it("does not clear a green pull request the builder never revised", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    const { gh, sent } = fakeGh(gatesPassed);
    const r = await finishRun({ ...base, gh, attempt: 2, pr: 5, buildResult: "refused" });
    expect(r.next).toBe("escalate");
    expect(r.reason).toContain("did not run");
    expect(sent.some((s) => s.method === "READY")).toBe(false);
  });
});

describe("verifierOutcome", () => {
  it("returns the verdict for the commit it was given on", async () => {
    storeVerifierReport();
    const { FactoryStore } = await import("../src/lib/store.js");
    const o = await verifierOutcome(new FactoryStore({} as never), WI, HEAD);
    expect(o.verdict).toBe("fail");
    expect(o.findings).toHaveLength(1);
  });

  it("ignores a verdict given on an earlier commit, because that code no longer exists", async () => {
    storeVerifierReport({ commit: "oldcommit" });
    const { FactoryStore } = await import("../src/lib/store.js");
    const o = await verifierOutcome(new FactoryStore({} as never), WI, HEAD);
    expect(o).toEqual({ verdict: null, findings: [], stored: null });
  });

  it("ignores a report stored with no commit, which an older runner wrote", async () => {
    storeVerifierReport();
    const stored = JSON.parse(files.get(`reports/${WI}/verifier.json`)!) as Record<string, unknown>;
    delete stored["commit"];
    files.set(`reports/${WI}/verifier.json`, JSON.stringify(stored));
    const { FactoryStore } = await import("../src/lib/store.js");
    expect((await verifierOutcome(new FactoryStore({} as never), WI, HEAD)).verdict).toBeNull();
  });
});

describe("failureKind", () => {
  it("is the change's fault when a static or test gate failed", () => {
    expect(failureKind(false, { verdict: null, findings: [], stored: null })).toBe("change_rejected");
  });
  it("is the change's fault when the verifier rejected it", () => {
    expect(failureKind(true, { verdict: "fail", findings: [], stored: null })).toBe("change_rejected");
  });
  it("is the factory's problem when the verifier never judged", () => {
    expect(failureKind(true, { verdict: null, findings: [], stored: null })).toBe("infrastructure");
    expect(failureKind(true, { verdict: "could_not_verify", findings: [], stored: null })).toBe("infrastructure");
  });
});

describe("agentOnlyFailure", () => {
  it("is true when the aggregate failed and no other gate did", () => {
    expect(agentOnlyFailure(gatesFailed.map((c) => ({ ...c, title: null, summary: null, text: null })))).toBe(true);
  });
  it("is false when a test gate failed too", () => {
    const checks = gatesFailed.map((c) => (c.name === "factory/gate-tests" ? { ...c, conclusion: "failure" } : c));
    expect(agentOnlyFailure(checks.map((c) => ({ ...c, title: null, summary: null, text: null })))).toBe(false);
  });
  it("is false when the gates passed", () => {
    expect(agentOnlyFailure(gatesPassed.map((c) => ({ ...c, title: null, summary: null, text: null })))).toBe(false);
  });
});

describe("a failed verification (the PR #72 case)", () => {
  it("goes back to the builder as the next attempt, with the verifier's findings", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    storeVerifierReport();
    const { gh, dispatched, sent } = fakeGh(gatesFailed);
    const r = await finishRun({ ...base, gh, attempt: 1, pr: 5 });

    expect(r).toMatchObject({ next: "retry", attempt: 2 });
    expect(dispatched).toEqual([{ workflow: "factory-run.yml", inputs: { work_item: WI, attempt: "2", pr_number: "5" } }]);

    // What the builder reads: the verifier's account, with a link and the measurement itself.
    const failures = JSON.parse(files.get(`gate-failures/${WI}.json`)!) as {
      verifier: { verdict: string; findings: { check: string; route: string; observed: string; evidence: { file: string; url: string; text?: string }[] }[] };
    };
    expect(failures.verifier.verdict).toBe("fail");
    expect(failures.verifier.findings[0]).toMatchObject({ check: "Loading state shows a skeleton header", route: "/analytics" });
    expect(failures.verifier.findings[0]!.evidence[0]).toMatchObject({ file: "analytics-header-probe.json", text: '{"width":0}' });
    expect(failures.verifier.findings[0]!.evidence[0]!.url).toContain("https://github.com/o/r/blob/mediasha/");

    // Said where the reviewer is looking.
    const comment = sent.find((s) => s.path.endsWith("/issues/5/comments"))!.body.body!;
    expect(comment).toContain("Attempt 1 did not pass");
    expect(comment).toContain("attempt 2 of 3");
    expect(comment).toContain("Loading state shows a skeleton header");
    expect(comment).toContain("Nothing is needed from you");
  });

  it("does not use an attempt when the verifier never judged the change; it runs the verifier again", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    const { gh, dispatched } = fakeGh(gatesFailed);
    const r = await finishRun({ ...base, gh, attempt: 1, pr: 5 });

    expect(r.next).toBe("reverify");
    expect(dispatched).toEqual([{ workflow: "factory-reverify.yml", inputs: { pr_number: "5", head_sha: HEAD } }]);
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!)).toMatchObject({ status: "in_review", reverifies: 1 });
    expect(files.has(`gate-failures/${WI}.json`)).toBe(false);
  });

  it("treats a verdict given on an earlier commit as no verdict at all", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    storeVerifierReport({ commit: "an-earlier-commit" });
    const { gh } = fakeGh(gatesFailed);
    expect((await finishRun({ ...base, gh, attempt: 1, pr: 5 })).next).toBe("reverify");
  });

  // Seen on a real run: attempt 3's builder found the code right and only re-recorded its proof,
  // so the PR kept the same commit. Its gates had judged the old proof, and the run escalated on them.
  it("judges the same commit again, using no attempt, when the builder pushed only new proof", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    files.set(`gate-failures/${WI}.json`, JSON.stringify({ head_sha: HEAD, attempt: 2 }));
    storeVerifierReport();
    const { gh, dispatched, sent } = fakeGh(gatesFailed);
    const r = await finishRun({ ...base, gh, attempt: 3, pr: 5 });

    expect(r).toMatchObject({ next: "reverify", attempt: 3, rejudge: true });
    expect(dispatched).toEqual([{ workflow: "factory-reverify.yml", inputs: { pr_number: "5", head_sha: HEAD } }]);
    const comment = sent.find((s) => s.path.endsWith("/issues/5/comments"))!.body.body!;
    expect(comment).toContain("fixed what it showed");
    expect(comment).not.toContain("could not run its checks");
  });

  it("decides as usual when the builder pushed a new commit", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    files.set(`gate-failures/${WI}.json`, JSON.stringify({ head_sha: "previouscommit", attempt: 1 }));
    storeVerifierReport();
    const { gh } = fakeGh(gatesFailed);
    expect(await finishRun({ ...base, gh, attempt: 2, pr: 5 })).toMatchObject({ next: "retry", attempt: 3 });
  });

  it("stops and says the factory is at fault after the verifier has failed to run three times", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running", { reverifies: 2 })));
    const { gh, dispatched, sent } = fakeGh(gatesFailed);
    const r = await finishRun({ ...base, gh, attempt: 1, pr: 5 });

    expect(r.next).toBe("escalate");
    expect(r.reason).toContain("never been judged");
    expect(dispatched).toEqual([]);
    expect(sent.some((s) => s.path.endsWith("/issues/5/comments"))).toBe(true);
  });

  it("still counts an attempt when a test gate failed, whatever the verifier said", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    const failedTests = gatesFailed.map((c) => (c.name === "factory/gate-tests" ? { ...c, conclusion: "failure" } : c));
    const { gh } = fakeGh(failedTests);
    expect(await finishRun({ ...base, gh, attempt: 1, pr: 5 })).toMatchObject({ next: "retry", attempt: 2 });
  });

  it("tells the next attempt it is the last one, and what already failed", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    files.set(
      `gate-failures/${WI}.json`,
      JSON.stringify({
        head_sha: "previouscommit",
        attempt: 1,
        recorded_at: "2026-12-01T00:00:00Z",
        items: [],
        verifier: { verdict: "fail", findings: [{ check: "Loading state shows a skeleton header", route: "/analytics", expected: "e", observed: "0 px wide" }] },
      }),
    );
    // The earlier attempt as the request's own history holds it (fix 7): every attempt reads that, not only the last failure file.
    files.set(
      "request-history/_9.json",
      JSON.stringify({
        schema: "request-history/1",
        request: "_9",
        entries: [{ at: "2026-12-01T00:00:00Z", work_item: WI, kind: "attempt_failed", attempt: 1, pr: 5, head_sha: "previouscommit", gates: [], findings: [{ check: "Loading state shows a skeleton header", route: "/analytics", observed: "0 px wide" }] }],
      }),
    );
    storeVerifierReport();
    const { gh } = fakeGh(gatesFailed);
    const r = await finishRun({ ...base, gh, attempt: 2, pr: 5 });
    expect(r).toMatchObject({ next: "retry", attempt: 3 });
    const failures = JSON.parse(files.get(`gate-failures/${WI}.json`)!) as { final_attempt?: boolean; note?: string; history: { attempt: number; findings: { observed: string }[] }[] };
    expect(failures.final_attempt).toBe(true);
    expect(failures.note).toContain("change the approach");
    expect(failures.history).toHaveLength(1);
    expect(failures.history[0]).toMatchObject({ attempt: 1, findings: [{ observed: "0 px wide" }] });
  });

  it("escalates at the cap with the verifier's findings in front of the person", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    storeVerifierReport();
    const { gh, sent } = fakeGh(gatesFailed);
    const r = await finishRun({ ...base, gh, attempt: 3, pr: 5 });
    expect(r.next).toBe("escalate");
    const body = sent.find((s) => s.path.endsWith("/issues/5/comments"))!.body.body!;
    expect(body).toContain("Loading state shows a skeleton header on /analytics");
    expect(body).toContain("0 px wide");
  });
});

describe("the run record after a failed verification", () => {
  it("includes the verifier's step and cost, charged under the gates workflow's run", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    files.set(`steps/900/agent-verification-1.json`, JSON.stringify({ role: "agent-verification", run_id: "900", attempt: 1, at: "2026-12-01T00:42:00Z", cost_usd: 0.63, duration_sec: 600 }));
    storeVerifierReport();
    const { gh } = fakeGh(gatesFailed);
    await finishRun({ ...base, gh, attempt: 1, pr: 5, gatesRun: "900" });
    const record = JSON.parse(files.get(`runs/${RUN}.json`)!) as { steps: { role: string; cost_usd: number }[]; cost_usd: number };
    expect(record.steps.find((s) => s.role === "verifier")).toMatchObject({ cost_usd: 0.63 });
    expect(record.cost_usd).toBeCloseTo(0.63, 4);
  });

  it("names the gates workflow's verifier job the verifier", async () => {
    files.set(`steps/900/agent-verification-host-1.json`, JSON.stringify({ role: "agent-verification-host", run_id: "900", attempt: 1, at: "t", cost_usd: 1, duration_sec: 1 }));
    const { FactoryStore } = await import("../src/lib/store.js");
    expect((await stepsFromRef(new FactoryStore({} as never), "900")).map((s) => s.role)).toEqual(["verifier"]);
  });
});

describe("retryReviewedItem (Retry on a draft in review)", () => {
  const parked = (attempt = 1) => files.set(`handoff/${RUN}.json`, JSON.stringify({ run: RUN, work_item: WI, pr: 5, attempt, build_result: "success", steps: [] }));
  const ask = (gh: never, maxAttempts = 3) => retryReviewedItem({ gh, workItem: WI, maxAttempts, now: () => "2026-12-01T05:00:00Z" });

  it("starts the builder again as the next attempt on the same PR, instead of silently doing nothing", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("in_review")));
    parked();
    storeVerifierReport();
    const { gh, dispatched } = fakeGh(gatesFailed);
    const r = await ask(gh);

    expect(r).toMatchObject({ kind: "retried", attempt: 2 });
    expect(dispatched).toEqual([{ workflow: "factory-run.yml", inputs: { work_item: WI, attempt: "2", pr_number: "5" } }]);
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("running");
    expect(files.has(`handoff/${RUN}.json`)).toBe(false);
    expect(files.has(`gate-failures/${WI}.json`)).toBe(true);
  });

  it("says so when the gates passed, rather than re-running a change that is fine", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("in_review")));
    const { gh, dispatched } = fakeGh(gatesPassed);
    const r = await ask(gh);
    expect(r.kind).toBe("nothing");
    expect(r.reason).toContain("waiting to be merged");
    expect(dispatched).toEqual([]);
  });

  it("says so when the gates have not reported, rather than starting a second build on top of them", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("in_review")));
    const { gh, dispatched } = fakeGh([{ name: "factory/gates", status: "in_progress", conclusion: null }]);
    expect((await ask(gh)).kind).toBe("nothing");
    expect(dispatched).toEqual([]);
  });

  it("runs the verifier again when it never judged the change, with no builder attempt", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("in_review")));
    const { gh, dispatched } = fakeGh(gatesFailed);
    expect((await ask(gh)).kind).toBe("reverified");
    expect(dispatched.map((d) => d.workflow)).toEqual(["factory-reverify.yml"]);
  });

  it("lets a person start a fresh round of attempts after the cap", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("in_review")));
    parked(3);
    storeVerifierReport();
    const { gh, dispatched } = fakeGh(gatesFailed);
    expect(await ask(gh)).toMatchObject({ kind: "retried", attempt: 2 });
    expect(dispatched[0]!.inputs["attempt"]).toBe("2");
  });

  // Seen live: a change stopped because the verifier could not finish checking.
  // Retry rebuilt it from attempt 1, the builder had nothing to change, no check
  // ran again, and the request went straight back to stopped.
  it("runs the verifier again on a change that stopped for a person without being rejected, and puts it back in review", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("escalated")));
    const { gh, dispatched } = fakeGh(gatesFailed);
    expect((await ask(gh)).kind).toBe("reverified");
    expect(dispatched.map((d) => d.workflow)).toEqual(["factory-reverify.yml"]);
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("in_review");
  });

  it("is not the path for an item with no pull request, or one still in the queue", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("escalated", { pr: null })));
    expect((await ask(fakeGh(gatesFailed).gh)).kind).toBe("not_reviewed");
    files.set(`work-items/${WI}.json`, JSON.stringify(item("queued")));
    expect((await ask(fakeGh(gatesFailed).gh)).kind).toBe("not_reviewed");
  });
});

describe("retryComment", () => {
  it("names each finding and promises nothing is needed from the reviewer", () => {
    const text = retryComment({ next: "retry", reason: "r", pr: 5, attempt: 2 }, 3, {
      verifier: { verdict: "fail", findings: [{ check: "Header skeleton", route: "/a", expected: "visible.", observed: "0 px wide." }] },
    });
    expect(text).toContain("Attempt 1 did not pass");
    expect(text).toContain("- **Header skeleton** (`/a`): expected visible; saw 0 px wide.");
  });

  it("falls back to the failing checks when the verifier said nothing", () => {
    const text = retryComment({ next: "retry", reason: "r", pr: 5, attempt: 2 }, 3, { items: [{ check: "factory/gate-tests", title: "2 tests failed" }] });
    expect(text).toContain("`factory/gate-tests`: 2 tests failed");
  });
});

describe("rerunFailedGates", () => {
  const run = (status: string, conclusion: string | null, id = 77) => ({
    workflow_runs: [{ id, status, conclusion, created_at: "2026-12-01T00:00:00Z" }],
    jobs: [{ name: "agent-verification-host / agent", conclusion: "failure" }],
  });

  // Seen live: a later run that only planned and skipped every gate ended as a
  // success, and was read as "the gates already passed" on a failed commit.
  it("acts on the newest run in which a gate ran, not a later one that judged nothing", async () => {
    const sent: string[] = [];
    const get = async (path: string): Promise<unknown> => {
      if (path.includes("/runs?")) {
        return { workflow_runs: [
          { id: 90, status: "completed", conclusion: "success", created_at: "2026-12-01T00:10:00Z" },
          { id: 77, status: "completed", conclusion: "failure", created_at: "2026-12-01T00:00:00Z" },
        ] };
      }
      return path.includes("/runs/90/")
        ? { jobs: [{ name: "plan", conclusion: "success" }, { name: "static", conclusion: "skipped" }] }
        : { jobs: [{ name: "plan", conclusion: "success" }, { name: "agent-verification-host / agent", conclusion: "failure" }] };
    };
    const said = await rerunFailedGates({
      gh: { repo: "o/r", get: get as never, send: (async (_m: string, p: string) => void sent.push(p)) as never },
      sha: HEAD, waitMs: 10, pollMs: 1, sleep: async () => undefined,
    });
    expect(sent).toEqual(["repos/o/r/actions/runs/77/rerun-failed-jobs"]);
    expect(said).toContain("run 77");
  });

  it("re-runs only the failed jobs of a finished run", async () => {
    const sent: string[] = [];
    const said = await rerunFailedGates({
      gh: { repo: "o/r", get: (async () => run("completed", "failure")) as never, send: (async (_m: string, p: string) => void sent.push(p)) as never },
      sha: HEAD, waitMs: 10, pollMs: 1, sleep: async () => undefined,
    });
    expect(sent).toEqual(["repos/o/r/actions/runs/77/rerun-failed-jobs"]);
    expect(said).toContain("run 77");
  });

  it("waits for a run that is still finishing, because GitHub refuses to re-run one in progress", async () => {
    const seen = [run("in_progress", null), run("in_progress", null), run("completed", "failure")];
    let i = 0;
    const sent: string[] = [];
    await rerunFailedGates({
      gh: { repo: "o/r", get: (async (p: string) => (p.includes("/jobs") ? seen[2] : seen[Math.min(i++, 2)])) as never, send: (async (_m: string, p: string) => void sent.push(p)) as never },
      sha: HEAD, waitMs: 100, pollMs: 1, sleep: async () => undefined,
    });
    expect(i).toBe(3);
    expect(sent).toHaveLength(1);
  });

  // "Failed jobs" would leave out a verifier whose job ended well without judging.
  it("runs the whole run again when the verifier's own job did not fail", async () => {
    const sent: string[] = [];
    const refused = { ...run("completed", "failure"), jobs: [{ name: "agent-verification-host / activation", conclusion: "success" }, { name: "agent-verification-host / agent", conclusion: "skipped" }, { name: "record", conclusion: "failure" }] };
    await rerunFailedGates({
      gh: { repo: "o/r", get: (async () => refused) as never, send: (async (_m: string, p: string) => void sent.push(p)) as never },
      sha: HEAD, waitMs: 10, pollMs: 1, sleep: async () => undefined,
    });
    expect(sent).toEqual(["repos/o/r/actions/runs/77/rerun"]);
  });

  it("leaves a run that passed alone", async () => {
    const sent: string[] = [];
    const said = await rerunFailedGates({
      gh: { repo: "o/r", get: (async () => run("completed", "success")) as never, send: (async (_m: string, p: string) => void sent.push(p)) as never },
      sha: HEAD, waitMs: 10, pollMs: 1, sleep: async () => undefined,
    });
    expect(sent).toEqual([]);
    expect(said).toContain("already passed");
  });

  it("gives up with a reason when no run ever finishes", async () => {
    await expect(
      rerunFailedGates({ gh: { repo: "o/r", get: (async () => run("in_progress", null)) as never, send: (async () => ({})) as never }, sha: HEAD, waitMs: 3, pollMs: 1, sleep: async () => undefined }),
    ).rejects.toThrow("no finished factory-gates run");
  });
});

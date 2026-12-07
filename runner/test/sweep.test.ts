import { describe, it, expect, vi, beforeEach } from "vitest";
import { runIntake, type IncomingEvent, type IntakeContext } from "../src/commands/intake.js";
import type { Policy } from "../src/lib/types.js";

/**
 * The sweep: what nobody would otherwise do. Each test sets up what the
 * factory's data ref and GitHub look like when something has gone quiet, and
 * checks what the sweep does about it and what it says on the PR or issue.
 */

// An in-memory data ref, as in autonomy-loop.test.ts.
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

const { stalledGatesAction, nudgeDue, awIssueAction, sweepStalledGates, sweepWaiting, sweepAwIssues, sweep, NUDGE_MARKER } = await import("../src/commands/sweep.js");
const { finishRun, retryReviewedItem } = await import("../src/commands/run-lifecycle.js");

const WI = "wi_01M8QD92ZM795J8VMCTRKH4ZJJ";
const RUN = "run_01M8QD92ZM795J8VMCTRKH4ZJK";
const HEAD = "abc1234def5678";
const NOW = "2026-12-05T12:00:00Z";
const ago = (ms: number): string => new Date(Date.parse(NOW) - ms).toISOString();
const H = 3_600_000;
const D = 24 * H;

const item = (status: string, extra: Record<string, unknown> = {}) => ({
  schema: "work-item/1",
  id: WI,
  created_at: "2026-11-01T00:00:00Z",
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

/** Put an item on the data ref and in the ledger, as the factory would have it. */
function seed(status: string, extra: Record<string, unknown> = {}): void {
  files.set(`work-items/${WI}.json`, JSON.stringify(item(status, extra)));
  files.set(
    "ledger.json",
    JSON.stringify({
      schema: "ledger/1",
      updated_at: NOW,
      open: [{ work_item: WI, pipeline: "product_work", status, pr: 5 }],
      recent: [],
      merge_queue: [],
    }),
  );
}

type Check = { name: string; status: string; conclusion: string | null };
const gatesFailed: Check[] = [
  { name: "factory/gate-static", status: "completed", conclusion: "success" },
  { name: "factory/gate-tests", status: "completed", conclusion: "success" },
  { name: "factory/gates", status: "completed", conclusion: "failure" },
];

interface World {
  checks?: Check[];
  pull?: { state?: string; draft?: boolean; updated_at?: string; labels?: { name: string }[] };
  comments?: Record<number, string[]>;
  gatesRuns?: { id: number; status: string; conclusion: string | null }[];
  issue?: { state: string; updated_at: string; labels: { name: string }[] };
  awIssues?: { number: number; title: string; body: string; created_at: string }[];
  laterSuccess?: boolean;
  runPull?: { state: string };
  openPulls?: unknown[];
}

/** A fake GitHub, with a world to read and a record of everything sent. */
function fakeGh(world: World = {}) {
  const sent: { method: string; path: string; body: Record<string, unknown> }[] = [];
  const dispatched: { workflow: string; inputs: Record<string, string> }[] = [];
  const pull = () => ({
    number: 5,
    state: "open",
    draft: false,
    updated_at: NOW,
    labels: [],
    head: { sha: HEAD, ref: "factory/x" },
    ...world.pull,
  });
  const gh = {
    repo: "o/r",
    pull: async () => pull(),
    get: async (path: string) => {
      if (path.includes("/check-runs")) return { check_runs: (world.checks ?? []).map((c) => ({ ...c, output: { title: c.name, summary: "s", text: null } })) };
      if (/\/pulls\/\d+$/.test(path)) return pull();
      if (path.includes("/pulls?state=open")) return world.openPulls ?? [];
      if (path.includes("/workflows/factory-gates.yml/runs")) return { workflow_runs: world.gatesRuns ?? [] };
      if (/\/issues\/\d+\/comments/.test(path)) {
        const n = Number(/issues\/(\d+)\/comments/.exec(path)![1]);
        const posted = sent.filter((s) => s.path.endsWith(`/issues/${n}/comments`)).map((s) => String(s.body["body"]));
        return [...(world.comments?.[n] ?? []), ...posted].map((body) => ({ body }));
      }
      if (/\/issues\/\d+$/.test(path)) return world.issue ?? { state: "open", updated_at: NOW, labels: [] };
      if (path.includes("/issues?state=open&labels=agentic-workflows")) return world.awIssues ?? [];
      if (/\/actions\/runs\/\d+$/.test(path)) return { workflow_id: 7, head_branch: "factory/x" };
      if (/\/actions\/workflows\/7\/runs/.test(path)) return { workflow_runs: world.laterSuccess === true ? [{ created_at: NOW }] : [] };
      throw new Error(`unexpected GET ${path}`);
    },
    send: async (method: string, path: string, body: Record<string, unknown>) => {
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

const comments = (sent: { path: string; body: Record<string, unknown> }[], n: number): string[] =>
  sent.filter((s) => s.path.endsWith(`/issues/${n}/comments`)).map((s) => String(s.body["body"]));

beforeEach(() => {
  files.clear();
});

describe("the decisions", () => {
  it("waits for gates that are still inside their deadline, and finishes the run when they did report", () => {
    expect(stalledGatesAction({ ageMs: H, aggregate: "missing", latestRun: null, rerunsDone: 0 })).toBe("wait");
    expect(stalledGatesAction({ ageMs: 3 * H, aggregate: "completed", latestRun: null, rerunsDone: 0 })).toBe("decide");
  });

  it("runs gates that never reported again once, then tells a person", () => {
    const done = { status: "completed", conclusion: "failure" };
    expect(stalledGatesAction({ ageMs: 3 * H, aggregate: "missing", latestRun: done, rerunsDone: 0 })).toBe("rerun");
    expect(stalledGatesAction({ ageMs: 3 * H, aggregate: "missing", latestRun: done, rerunsDone: 1 })).toBe("escalate");
    expect(stalledGatesAction({ ageMs: 3 * H, aggregate: "missing", latestRun: null, rerunsDone: 0 })).toBe("escalate");
  });

  it("leaves a gates run that is still going alone, until it has gone on far too long", () => {
    const going = { status: "in_progress", conclusion: null };
    expect(stalledGatesAction({ ageMs: 3 * H, aggregate: "pending", latestRun: going, rerunsDone: 0 })).toBe("wait");
    expect(stalledGatesAction({ ageMs: 7 * H, aggregate: "pending", latestRun: going, rerunsDone: 0 })).toBe("escalate");
  });

  it("reminds once, after a day", () => {
    expect(nudgeDue({ idleMs: 2 * H, nudgedAt: undefined })).toBe(false);
    expect(nudgeDue({ idleMs: 2 * D, nudgedAt: undefined })).toBe(true);
    expect(nudgeDue({ idleMs: 9 * D, nudgedAt: ago(D) })).toBe(false);
  });

  it("closes the factory's own issues that something later answered, and asks for a recompile for a stale lock", () => {
    expect(awIssueAction({ title: "[aw] Verifier: reported incomplete result", answeredByLaterSuccess: true, pullClosed: false })).toBe("close");
    expect(awIssueAction({ title: "[aw] Verifier: reported incomplete result", answeredByLaterSuccess: false, pullClosed: true })).toBe("close");
    expect(awIssueAction({ title: "[aw] Verifier: has stale lock file", answeredByLaterSuccess: false, pullClosed: false })).toBe("recompile");
    expect(awIssueAction({ title: "[aw] Verifier: engine driver crashed", answeredByLaterSuccess: false, pullClosed: false })).toBe("leave");
  });
});

describe("gates that never reported", () => {
  const park = (parkedAgo: number): void => {
    files.set(`handoff/${RUN}.json`, JSON.stringify({ run: RUN, work_item: WI, pr: 5, attempt: 1, build_result: "success", steps: [], parked_at: ago(parkedAgo) }));
    files.set(`live/${RUN}.json`, JSON.stringify({ run: RUN, work_item: WI, started_at: ago(parkedAgo) }));
  };

  it("runs them again once, says so on the PR, and starts their clock over", async () => {
    seed("in_review");
    park(3 * H);
    const w = fakeGh({ checks: [], gatesRuns: [{ id: 99, status: "completed", conclusion: "failure" }] });
    const done = await sweepStalledGates({ gh: w.gh, now: NOW, maxAttempts: 3 });
    expect(done).toEqual([`${WI}: the gates never reported, ran them again`]);
    expect(w.sent.some((s) => s.path.endsWith("/actions/runs/99/rerun-failed-jobs"))).toBe(true);
    expect(comments(w.sent, 5)[0]).toContain("ran them again");
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).gate_reruns).toBe(1);
    expect(JSON.parse(files.get(`handoff/${RUN}.json`)!).parked_at).toBe(NOW);
  });

  it("escalates, with a comment, when running them again did not help", async () => {
    seed("in_review", { gate_reruns: 1 });
    park(3 * H);
    const w = fakeGh({ checks: [], gatesRuns: [{ id: 99, status: "completed", conclusion: "failure" }] });
    await sweepStalledGates({ gh: w.gh, now: NOW, maxAttempts: 3 });
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("escalated");
    expect(files.has(`handoff/${RUN}.json`)).toBe(false);
    expect(comments(w.sent, 5)[0]).toContain("The factory stopped here");
  });

  it("finishes the run itself when the gates did report and nothing acted on them", async () => {
    seed("in_review");
    park(5 * H);
    // A failing test gate, so this is the change's failure and not the verifier's.
    const testsFailed = gatesFailed.map((c) => (c.name === "factory/gate-tests" ? { ...c, conclusion: "failure" } : c));
    const w = fakeGh({ checks: testsFailed, gatesRuns: [{ id: 99, status: "completed", conclusion: "failure" }] });
    const done = await sweepStalledGates({ gh: w.gh, now: NOW, maxAttempts: 3 });
    expect(done[0]).toContain("the gates had finished and nothing had acted");
    // A failed gate is a retry, the same as if `decide` had run.
    expect(w.dispatched.find((d) => d.workflow === "factory-run.yml")?.inputs["attempt"]).toBe("2");
  });

  it("does nothing to a PR that carries the hold label", async () => {
    seed("in_review");
    park(5 * H);
    const w = fakeGh({ checks: [], pull: { labels: [{ name: "factory:hold" }] }, gatesRuns: [] });
    expect(await sweepStalledGates({ gh: w.gh, now: NOW, maxAttempts: 3 })).toEqual([]);
    expect(w.sent).toEqual([]);
  });
});

describe("work waiting on a person", () => {
  it("reminds once that a passed change is ready for them, and never twice", async () => {
    seed("in_review");
    const w = fakeGh({ pull: { updated_at: ago(2 * D) } });
    expect(await sweepWaiting({ gh: w.gh, now: NOW })).toEqual([`${WI}: reminded that it waits on a person`]);
    const text = comments(w.sent, 5);
    expect(text).toHaveLength(1);
    expect(text[0]).toContain(NUDGE_MARKER);
    expect(text[0]).toContain("ready for you");
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).nudged_at).toBe(NOW);
    expect(await sweepWaiting({ gh: w.gh, now: NOW })).toEqual([]);
  });

  it("does not remind about a draft the factory is still working on, or a PR on hold", async () => {
    seed("in_review");
    expect(await sweepWaiting({ gh: fakeGh({ pull: { draft: true, updated_at: ago(2 * D) } }).gh, now: NOW })).toEqual([]);
    expect(await sweepWaiting({ gh: fakeGh({ pull: { updated_at: ago(2 * D), labels: [{ name: "factory:hold" }] } }).gh, now: NOW })).toEqual([]);
  });

  it("says why an escalated change is waiting", async () => {
    seed("escalated", { last_error: "the gates never reported" });
    const w = fakeGh({ pull: { updated_at: ago(2 * D) } });
    await sweepWaiting({ gh: w.gh, now: NOW });
    expect(comments(w.sent, 5)[0]).toContain("the gates never reported");
  });

  it("closes a change nobody touched in a month, saying the factory did it", async () => {
    seed("in_review");
    const w = fakeGh({ pull: { updated_at: ago(31 * D) } });
    const done = await sweepWaiting({ gh: w.gh, now: NOW });
    expect(done[0]).toContain("closed, untouched for 31 days");
    expect(comments(w.sent, 5)[0]).toContain("Closed because the factory closed it as abandoned");
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("rejected");
  });

  it("closes a question nobody answered in two weeks, and reminds before that", async () => {
    seed("needs_info", { pr: null });
    const late = fakeGh({ issue: { state: "open", updated_at: ago(15 * D), labels: [] } });
    expect((await sweepWaiting({ gh: late.gh, now: NOW }))[0]).toContain("closed, the question went unanswered");
    expect(late.sent.some((s) => s.method === "PATCH" && s.path.endsWith("/issues/9"))).toBe(true);

    files.clear();
    seed("needs_info", { pr: null });
    const soon = fakeGh({ issue: { state: "open", updated_at: ago(2 * D), labels: [] } });
    expect((await sweepWaiting({ gh: soon.gh, now: NOW }))[0]).toContain("reminded about the open question");
  });

  it("reminds the person that setup waits for them, once", async () => {
    files.set("ledger.json", JSON.stringify({ schema: "ledger/1", updated_at: NOW, open: [], recent: [], merge_queue: [] }));
    const w = fakeGh({ openPulls: [{ number: 73, state: "open", draft: false, updated_at: ago(2 * D), labels: [], head: { sha: "x", ref: "factory/setup-1" } }] });
    expect(await sweepWaiting({ gh: w.gh, now: NOW })).toEqual(["setup PR #73: reminded that it waits on a person"]);
    expect(await sweepWaiting({ gh: w.gh, now: NOW })).toEqual([]);
  });
});

describe("the factory's own issues", () => {
  const issue = (title: string) => ({ number: 74, title, body: "Run https://github.com/o/r/actions/runs/123", created_at: ago(D) });

  it("closes one a later successful run answered, with a comment", async () => {
    const w = fakeGh({ awIssues: [issue("[aw] Verifier: reported incomplete result")], laterSuccess: true });
    expect(await sweepAwIssues({ gh: w.gh, now: NOW })).toEqual(["#74: closed, a later run passed"]);
    expect(w.sent.find((s) => s.method === "PATCH")?.body).toMatchObject({ state: "closed" });
    expect(comments(w.sent, 74)[0]).toContain("passed");
  });

  it("leaves one nothing has answered", async () => {
    const w = fakeGh({ awIssues: [issue("[aw] Verifier: engine driver crashed")], laterSuccess: false });
    expect(await sweepAwIssues({ gh: w.gh, now: NOW })).toEqual([]);
    expect(w.sent).toEqual([]);
  });

  it("asks for a recompile for a stale lock file, once", async () => {
    const w = fakeGh({ awIssues: [issue("[aw] Verifier: has stale lock file")] });
    expect((await sweepAwIssues({ gh: w.gh, now: NOW }))[0]).toContain("asked for a recompile");
    expect(w.dispatched[0]?.workflow).toBe("factory-recompile.yml");
    expect(await sweepAwIssues({ gh: w.gh, now: NOW })).toEqual([]);
    expect(w.dispatched).toHaveLength(1);
  });
});

describe("the sweep as a whole", () => {
  it("runs at most every half hour, and one sweep failing does not stop the others", async () => {
    files.set("ledger.json", JSON.stringify({ schema: "ledger/1", updated_at: NOW, open: [], recent: [], merge_queue: [] }));
    const w = fakeGh();
    const bad = {
      ...(w.gh as object),
      get: async (path: string) => {
        if (path.includes("agentic-workflows")) throw new Error("boom");
        return (w.gh as unknown as { get: (p: string) => Promise<unknown> }).get(path);
      },
    } as never;
    // The issue list is caught and returns nothing, so no sweep reports a failure here.
    expect((await sweep({ gh: bad, now: NOW, maxAttempts: 3 })).actions).toEqual([]);
    expect(files.has("sweep.json")).toBe(true);
    // A second look a minute later does nothing.
    expect((await sweep({ gh: w.gh, now: new Date(Date.parse(NOW) + 60_000).toISOString(), maxAttempts: 3 })).actions).toEqual([]);
  });
});

describe("the hold label", () => {
  it("stops a failed verification from being retried, and says why", async () => {
    seed("in_review");
    files.set(`handoff/${RUN}.json`, JSON.stringify({ run: RUN, work_item: WI, pr: 5, attempt: 1, build_result: "success", steps: [] }));
    const w = fakeGh({ checks: gatesFailed, pull: { draft: true, labels: [{ name: "factory:hold" }] } });
    const r = await finishRun({ gh: w.gh, workItem: WI, runId: RUN, attempt: 1, maxAttempts: 3, pr: 5, buildResult: "success", now: () => NOW, waitMs: 0, pollMs: 1 });
    expect(r.next).toBe("timed_out");
    expect(w.dispatched).toEqual([]);
    expect(comments(w.sent, 5)[0]).toContain("factory:hold");
  });
});

describe("a reviewer's request for changes", () => {
  it("revises a change whose gates are green, as the next attempt on the same PR, and hands the builder their words", async () => {
    seed("in_review");
    const w = fakeGh({ checks: [{ name: "factory/gates", status: "completed", conclusion: "success" }] });
    const r = await retryReviewedItem({ gh: w.gh, workItem: WI, maxAttempts: 3, now: () => NOW, feedback: { by: "philip", text: "The empty state is missing.", url: "https://x/c1" } });
    expect(r.kind).toBe("retried");
    expect(w.dispatched[0]).toEqual({ workflow: "factory-run.yml", inputs: { work_item: WI, attempt: "2", pr_number: "5" } });
    const handed = JSON.parse(files.get(`gate-failures/${WI}.json`)!);
    expect(handed.reviewer).toMatchObject({ by: "philip", text: "The empty state is missing." });
    expect(handed.note).toContain("asked for changes");
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).revisions).toBe(1);
    expect(comments(w.sent, 5)[0]).toContain("Revising this change");
  });

  it("stops after three revisions", async () => {
    seed("in_review", { revisions: 3 });
    const w = fakeGh({ checks: [{ name: "factory/gates", status: "completed", conclusion: "success" }] });
    const r = await retryReviewedItem({ gh: w.gh, workItem: WI, maxAttempts: 3, now: () => NOW, feedback: { by: "philip", text: "More." } });
    expect(r.kind).toBe("nothing");
    expect(w.dispatched).toEqual([]);
  });

  it("is decided by intake only for a trusted change request on a product PR", () => {
    const policy: Policy = {
      schema: "policy/1",
      trust: { associations: ["OWNER", "MEMBER", "COLLABORATOR"], accept_label: "factory:accept", integration_bots: [] },
      paths: { definition: [".factory/definition/**"], guardrails: [".factory/guardrails/**"], tests: ["**/*.test.*"], protected: [".github/workflows/**"] },
      pipelines: { product_work: { may_change: ["code", "tests"] }, hardening: { may_change: ["code", "tests"] } },
      tests: { declared_edits: "required" },
      weakening: { requires: "trusted_human_approval", detects: [] },
    } as unknown as Policy;
    const ctx = (): IntakeContext => ({
      policy,
      triggers: { issues: true, comments: true, ci_failure_on_main: true, dashboard_dispatch: true },
      cursor: 0,
      openItems: [],
      prItems: { "7": { work_item: "wi_PRODUCT", pipeline: "product_work" }, "8": { work_item: "wi_HARDEN", pipeline: "hardening" } },
      newId: () => "wi_NEW",
    });
    const review = (over: Partial<IncomingEvent>): IncomingEvent => ({
      id: 1, kind: "pr_review", at: NOW, actor: "philip", actor_association: "OWNER", body: "Please add the empty state.", ref: "#7", pr: 7, review_state: "CHANGES_REQUESTED", url: "https://x/r1", ...over,
    });
    const revised = runIntake([review({})], ctx()).decisions[0]!;
    expect(revised.revises).toMatchObject({ work_item: "wi_PRODUCT", by: "philip", text: "Please add the empty state." });
    // Still teaches the factory something for next time.
    expect(revised.outcome).toBe("correction_captured");
    expect(runIntake([review({ pr: 8, ref: "#8" })], ctx()).decisions[0]!.revises).toBeUndefined();
    expect(runIntake([review({ actor: "rando", actor_association: "NONE" })], ctx()).decisions[0]!.revises).toBeUndefined();
    expect(runIntake([review({ review_state: "COMMENTED" })], ctx()).decisions[0]!.revises).toBeUndefined();
  });
});

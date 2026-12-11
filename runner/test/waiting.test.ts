import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { INTERNAL_WORDS } from "../src/lib/messages.js";

// The same in-memory data ref the lifecycle test uses.
const files = new Map<string, string>();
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

const { DECISION_KIND, RETRY_KIND, RETRY_NOTHING, waitingFor, waitingAfterRetry, withWaiting } = await import("../src/commands/waiting.js");
const { finishRun, retryReviewedItem, startRun } = await import("../src/commands/run-lifecycle.js");
import type { AfterGatesReport, RetryReviewedReport } from "../src/commands/run-lifecycle.js";
import type { WaitCause, RetryNothing } from "../src/commands/waiting.js";

const AT = "2026-11-20T01:00:00Z";
const CAUSES: readonly (WaitCause | undefined)[] = [undefined, "hold", "budget", "stopped_trying", "needs_person", "never_judged", "unreadable", "other"];
const RETRY_CAUSES = Object.keys(RETRY_NOTHING) as RetryNothing[];

/** A reader who has never met the factory must be able to read every line. */
function plain(text: string): void {
  expect(text.trim().length).toBeGreaterThan(20);
  expect(text).toMatch(/[.?]$/);
  for (const w of INTERNAL_WORDS) expect(text, `${text} says ${w}`).not.toMatch(w);
  expect(text).not.toMatch(/\b(wait_sandbox|awaiting_gates|timed_out|reverify|requeued|escalate)\b/);
}

describe("no change is parked without a reason", () => {
  it("every decision finishRun can make says what it waits for and what ends the wait, or says it waits for nothing", () => {
    const states = Object.keys(DECISION_KIND) as AfterGatesReport["next"][];
    expect(states.length).toBeGreaterThanOrEqual(12);
    for (const next of states) {
      for (const cause of CAUSES) {
        const report: AfterGatesReport = { next, reason: "r", pr: 5, attempt: 2, ...(cause === undefined ? {} : { cause }) };
        const w = waitingFor(report, AT, 3);
        if (DECISION_KIND[next] === "ends") {
          expect(w, `${next} ends the run and waits for nothing`).toBeNull();
          continue;
        }
        expect(w, `${next} parks the change, so it must say why`).not.toBeNull();
        plain(w!.for);
        plain(w!.ends_when);
        expect(w!.state).toBe(next);
        expect(w!.since).toBe(AT);
        // A builder attempt is the factory acting; every other parked state waits for someone or something else.
        expect(w!.acting === true).toBe(DECISION_KIND[next] === "acts");
      }
    }
  });

  it("every answer a retry can give does the same", () => {
    for (const kind of Object.keys(RETRY_KIND) as RetryReviewedReport["kind"][]) {
      if (kind !== "nothing") {
        const w = waitingAfterRetry(kind, undefined, 2, AT, 3);
        if (RETRY_KIND[kind] === "ends") expect(w).toBeNull();
        else {
          expect(w).not.toBeNull();
          plain(w!.for);
          plain(w!.ends_when);
        }
        continue;
      }
      for (const cause of RETRY_CAUSES) {
        const w = waitingAfterRetry("nothing", cause, undefined, AT, 3);
        if (RETRY_NOTHING[cause] === "already_recorded") expect(w, `${cause} already has its own record`).toBeNull();
        else {
          expect(w, `${cause} parks the change, so it must say why`).not.toBeNull();
          plain(w!.for);
          plain(w!.ends_when);
        }
      }
    }
  });

  it("a decision the lifecycle writes in code is one the classification knows (a new state cannot be added unseen)", () => {
    const source = readFileSync(new URL("../src/commands/run-lifecycle.ts", import.meta.url), "utf8");
    const named = new Set([...source.matchAll(/next: "([a-z_]+)"/g)].map((m) => m[1]!));
    for (const n of named) expect(Object.keys(DECISION_KIND), `${n} is decided in run-lifecycle.ts but not classified in waiting.ts`).toContain(n);
  });
});

describe("the waiting record on the request", () => {
  it("keeps the first 'since' while the change keeps waiting for the same thing", () => {
    const first = withWaiting({ id: "x" }, waitingFor({ next: "wait_sandbox", reason: "r", pr: 5, attempt: 1 }, "2026-11-20T01:00:00Z", 3));
    const again = withWaiting(first, waitingFor({ next: "wait_sandbox", reason: "r", pr: 5, attempt: 1 }, "2026-11-20T05:00:00Z", 3));
    expect((again as unknown as { waiting: { since: string } }).waiting.since).toBe("2026-11-20T01:00:00Z");
  });
  it("is removed when there is nothing to wait for", () => {
    const parked = withWaiting({ id: "x" }, waitingFor({ next: "verify", reason: "r", pr: 5, attempt: 1 }, AT, 3));
    expect("waiting" in withWaiting(parked, null)).toBe(false);
  });
});

const WI = "wi_01M7XHGA7F5CNWC3BD3BSP0WYW";
const RUN = "run_01M7XHGA7F5CNWC3BD3BSP0WYX";
const item = (status: string) => ({
  schema: "work-item/1", id: WI, created_at: "2026-11-20T00:00:00Z", source: { kind: "issue", ref: "#9", actor: "someone" }, trigger_class: "request",
  pipeline: "product_work", title: "Show the total", body: "", priority: "normal", fingerprint: `sha256:${"a".repeat(64)}`, status, runs: [], pr: null,
});

function fakeGh(checks: { name: string; status: string; conclusion: string | null }[], labels: string[] = []) {
  const dispatched: Record<string, string>[] = [];
  const gh = {
    repo: "o/r",
    pull: async () => ({ number: 5, draft: true, node_id: "PR_x", head: { sha: "abc1234" }, labels: labels.map((name) => ({ name })) }),
    get: async (path: string) => {
      if (path.includes("/check-runs")) return { check_runs: checks.map((c) => ({ ...c, output: { title: c.name, summary: "s", text: null } })) };
      throw new Error(`unexpected GET ${path}`);
    },
    send: async () => ({}),
    markReady: async () => undefined,
    dispatchWorkflow: async (_w: string, _r: unknown, inputs: Record<string, string>) => void dispatched.push(inputs),
  };
  return { gh: gh as never, dispatched };
}
const base = { workItem: WI, runId: RUN, maxAttempts: 3, buildResult: "success", now: () => AT, waitMs: 60_000, pollMs: 1, sleep: async () => undefined };
const stored = (): { status: string; waiting?: { state: string; for: string; ends_when: string; acting?: boolean } } => JSON.parse(files.get(`work-items/${WI}.json`)!) as never;

beforeEach(() => files.clear());

describe("what the lifecycle writes on the request", () => {
  it("a change the sandbox could not judge says it waits for a repair, and what ends that", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    files.set(`live/${RUN}.json`, JSON.stringify({ started_at: "2026-11-22T00:00:00.000Z" }));
    files.set("sandbox-reports/abc.json", JSON.stringify({ work_item: WI, reported_at: "2026-11-22T00:10:00.000Z", last_reported_at: "2026-11-22T00:10:00.000Z" }));
    const { gh } = fakeGh([{ name: "factory/gate-static", status: "completed", conclusion: "success" }, { name: "factory/gates", status: "completed", conclusion: "failure" }]);
    const r = await finishRun({ ...base, gh, attempt: 3, pr: 5 });
    expect(r.next).toBe("wait_sandbox");
    expect(stored().waiting).toMatchObject({ state: "wait_sandbox" });
    expect(stored().waiting!.for).toMatch(/repair to the sandbox/);
    expect(stored().waiting!.ends_when).toMatch(/checked again/);
  });

  it("a change handed back to the builder says so, and the next run clears it", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    const { gh } = fakeGh([{ name: "factory/gate-static", status: "completed", conclusion: "failure" }, { name: "factory/gates", status: "completed", conclusion: "failure" }]);
    const r = await finishRun({ ...base, gh, attempt: 1, pr: 5 });
    expect(r.next).toBe("retry");
    expect(stored().waiting).toMatchObject({ state: "retry", acting: true });
    expect(stored().waiting!.for).toContain("attempt 2 of 3");
    await startRun({ gh, workItem: WI, attempt: 2, escalate: false, firstStep: "builder", now: AT, runId: "run_01M7XHGA7F5CNWC3BD3BSP0WYY" });
    expect(stored().waiting).toBeUndefined();
  });

  it("a change on hold says it waits for the label to come off", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    const { gh } = fakeGh([{ name: "factory/gate-static", status: "completed", conclusion: "failure" }, { name: "factory/gates", status: "completed", conclusion: "failure" }], ["factory:hold"]);
    const r = await finishRun({ ...base, gh, attempt: 1, pr: 5 });
    expect(r).toMatchObject({ next: "timed_out", cause: "hold" });
    expect(stored().waiting!.for).toMatch(/hold label/);
    expect(stored().waiting!.ends_when).toMatch(/remove the hold label/);
  });

  it("a person's retry on a held change leaves the reason on the request", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify({ ...item("in_review"), pr: 5 }));
    const { gh } = fakeGh([{ name: "factory/gate-static", status: "completed", conclusion: "failure" }, { name: "factory/gates", status: "completed", conclusion: "failure" }], ["factory:hold"]);
    const r = await retryReviewedItem({ gh, workItem: WI, maxAttempts: 3, now: () => AT });
    expect(r).toMatchObject({ kind: "nothing", cause: "held" });
    expect(stored().waiting).toMatchObject({ state: "held" });
  });
});

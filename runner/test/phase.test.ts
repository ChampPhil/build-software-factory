import { describe, it, expect, vi, beforeEach } from "vitest";

// An in-memory data ref, so the phases are tested for what the lifecycle writes.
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
      updateJson: async (p: string, step: (c: unknown) => { next: unknown; result: unknown }, message = "") => {
        const r = step(files.has(p) ? JSON.parse(files.get(p)!) : null);
        if (r.next !== null) {
          const schema = real.schemaFor(p);
          if (schema !== null) (await import("../src/lib/schema.js")).assertValid(schema, r.next);
          files.set(p, JSON.stringify(r.next));
          commits.push(message);
        }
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

const { startRun, finishRun, advanceLiveForActionsRun, setLiveStepForItem, recordLiveProgress } = await import("../src/commands/run-lifecycle.js");
const { setPhase, isStale, appendPhase, phaseAfter, PHASES } = await import("../src/commands/phase.js");

const WI = "wi_01M7XHGA7F5CNWC3BD3BSP0WYW";
const RUN = "run_01M7XHGA7F5CNWC3BD3BSP0WYX";
const item = (pipeline: string, status = "queued") => ({
  schema: "work-item/1",
  id: WI,
  created_at: "2026-11-20T00:00:00Z",
  source: { kind: "issue", ref: "#9", actor: "someone" },
  trigger_class: "request",
  pipeline,
  title: "Show the total",
  body: "",
  priority: "normal",
  fingerprint: `sha256:${"a".repeat(64)}`,
  status,
  runs: [],
  pr: null,
});
const gh = {
  repo: "o/r",
  pull: async () => ({ number: 5, draft: true, node_id: "PR_x", head: { sha: "abc1234" }, labels: [] }),
  get: async () => ({ check_runs: [] }),
  send: async () => ({}),
  markReady: async () => undefined,
  dispatchWorkflow: async () => undefined,
} as never;
const base = { workItem: WI, runId: RUN, maxAttempts: 3, buildResult: "skipped", now: () => "2026-11-20T01:00:00Z", waitMs: 0, pollMs: 1, sleep: async () => undefined };
 
const live = (): any => JSON.parse(files.get(`live/${RUN}.json`)!);  
const FIRST: Record<string, string> = { product_work: "spec", gardening: "gardener", hardening: "hardener", definition: "brainstorm" };

beforeEach(() => {
  files.clear();
  commits.length = 0;
});

describe("phases: every pipeline's hand-offs write a phase", () => {
  for (const pipeline of ["product_work", "gardening", "hardening", "definition"]) {
    it(`${pipeline}: starting up, working, handing over, then done, with no gap between them`, async () => {
      files.set(`work-items/${WI}.json`, JSON.stringify(item(pipeline)));
      await startRun({ gh, workItem: WI, attempt: 1, escalate: false, firstStep: FIRST[pipeline]!, now: "2026-11-20T00:30:00Z", runId: RUN, actionsRun: 123 });
      expect(live().phase).toEqual({ name: "starting_up", since: "2026-11-20T00:30:00Z" });

      await setLiveStepForItem(gh, WI, "verifier");
      expect(live().phase.name).toBe("working");

      await advanceLiveForActionsRun(gh, "123", "builder", 0.5);
      expect(live().phase.name).toBe("handing_over");

      await recordLiveProgress(gh, WI, { check_id: 1, sha: "abcdef1", role: "verifier" });
      expect(live().phase.name).toBe("working");

      const r = await finishRun({ ...base, gh, attempt: 1, pr: null });
      expect(r.next).toBe("requeued");
      // The live record ends with the run; the run record keeps the phases.
      const phases = JSON.parse(files.get(`runs/${RUN}.json`)!).phases as { name: string; at: string; ended_at: string | null }[];
      expect(phases.map((p) => p.name)).toEqual(["starting_up", "working", "handing_over", "working", "handing_over", "done"]);
      phases.slice(0, -1).forEach((p, i) => {
        expect(p.ended_at).toBe(phases[i + 1]!.at);
      });
      expect(phases.at(-1)!.ended_at).toBeNull();
    });
  }

  it("a run handed to the gates is waiting on checks, on its live record and its run record", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("product_work")));
    await startRun({ gh, workItem: WI, attempt: 1, escalate: false, firstStep: "builder", now: "2026-11-20T00:30:00Z", runId: RUN });
    const r = await finishRun({ ...base, gh, attempt: 1, pr: 5, buildResult: "success" });
    expect(r.next).toBe("awaiting_gates");
    expect(live().phase.name).toBe("waiting_on_checks");
    expect(JSON.parse(files.get(`runs/${RUN}.json`)!).phases.at(-1)).toMatchObject({ name: "waiting_on_checks", ended_at: null });
  });

  it("a run that escalates ends waiting on a person", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify({ ...item("product_work", "queued"), requeues: 2 }));
    await startRun({ gh, workItem: WI, attempt: 1, escalate: false, firstStep: "builder", now: "2026-11-20T00:30:00Z", runId: RUN });
    const r = await finishRun({ ...base, gh, attempt: 1, pr: null });
    expect(r.next).toBe("escalate");
    expect(JSON.parse(files.get(`runs/${RUN}.json`)!).phases.at(-1).name).toBe("waiting_on_person");
  });
});

describe("setPhase", () => {
  it("sets the phase with its end and what comes next, once, and writes nothing when repeated", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("product_work")));
    await startRun({ gh, workItem: WI, attempt: 1, escalate: false, firstStep: "builder", now: "2026-11-20T00:30:00Z", runId: RUN });
    expect(await setPhase(gh, RUN, "paused", { at: "2026-11-20T00:40:00Z", until: "2026-11-20T01:00:00Z", next: "Build resumes" })).toBe(true);
    expect(live().phase).toEqual({ name: "paused", since: "2026-11-20T00:40:00Z", until: "2026-11-20T01:00:00Z", next: "Build resumes" });
    const before = commits.length;
    expect(await setPhase(gh, RUN, "paused", { at: "2026-11-20T00:41:00Z", until: "2026-11-20T01:00:00Z", next: "Build resumes" })).toBe(false);
    expect(commits.length).toBe(before);
    expect(live().phases.map((p: { name: string }) => p.name)).toEqual(["starting_up", "paused"]);
  });

  it("leaves a run with no record alone", async () => {
    expect(await setPhase(gh, RUN, "working")).toBe(false);
    expect(files.size).toBe(0);
  });

  it("names exactly the contract's phases", () => {
    expect([...PHASES]).toEqual(["waiting_for_runner", "starting_up", "working", "handing_over", "waiting_on_checks", "waiting_on_person", "paused", "blocked", "done"]);
    expect(phaseAfter("wait_sandbox")).toBe("blocked");
    expect(appendPhase([], "working", "2026-11-20T00:00:00Z")).toEqual([{ name: "working", at: "2026-11-20T00:00:00Z", ended_at: null }]);
  });
});

describe("isStale", () => {
  it("is stale past the limit, or with no heartbeat, and fresh within it", () => {
    const now = "2026-11-20T00:10:00Z";
    expect(isStale("2026-11-20T00:09:00Z", now, 120)).toBe(false);
    expect(isStale("2026-11-20T00:07:00Z", now, 120)).toBe(true);
    expect(isStale(null, now, 120)).toBe(true);
    expect(isStale("not a time", now, 120)).toBe(true);
    expect(isStale("2026-11-20T00:09:00Z", Date.parse(now), 60)).toBe(false);
  });
});

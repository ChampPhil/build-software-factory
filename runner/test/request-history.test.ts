import { describe, it, expect, vi, beforeEach } from "vitest";
import { condense, earlierFailures, failedAttempts, repeatedFindings, stopReason, shouldStop, withEntries, requestKey, historyPath, type HistoryEntry, type RequestHistory } from "../src/commands/request-history.js";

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

const { finishRun, gateFailuresPath, prClosed } = await import("../src/commands/run-lifecycle.js");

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

function fakeGh(checks: { name: string; status: string; conclusion: string | null; text?: string }[][]) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  const dispatched: Record<string, string>[] = [];
  let poll = 0;
  const gh = {
    repo: "o/r",
    pull: async () => ({ number: 5, draft: true, node_id: "PR_x", head: { sha: "abc1234" }, labels: [] }),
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


const failed = (n: number, wi: string, check = "promise-2", observed = "a direct sign-up still got a workspace when the cap was full"): HistoryEntry => ({
  at: `2026-11-1${n}T00:00:00Z`,
  work_item: wi,
  kind: "attempt_failed",
  attempt: n,
  head_sha: `sha${n}`,
  gates: [{ check: "factory/gates", title: "failed" }],
  findings: [{ check, observed }],
});
const hist = (...entries: HistoryEntry[]): RequestHistory => ({ schema: "request-history/1", request: "_9", entries });
const failing = [
  { name: "factory/gate-static", status: "completed", conclusion: "failure", text: "lib/a.ts:3 no-unused-vars" },
  { name: "factory/gates", status: "completed", conclusion: "failure" },
];

describe("a request's history (fix 7)", () => {
  it("counts failed attempts across work items, and a stop or a merge starts the count again", () => {
    const h = hist(failed(1, "wi_a"), failed(2, "wi_b"));
    expect(failedAttempts(h)).toBe(2);
    expect(shouldStop(h, failed(3, "wi_c"), 3)).toBe(true);
    expect(shouldStop(h, failed(3, "wi_c"), 4)).toBe(false);
    const stopped = withEntries(h, [{ at: "t", work_item: "wi_b", kind: "stopped", note: "x" }]);
    expect(failedAttempts(stopped)).toBe(0);
    const merged = withEntries(h, [{ at: "t", work_item: "wi_b", kind: "pr_closed", pr: 4, note: "merged" }]);
    expect(failedAttempts(merged)).toBe(0);
  });

  it("does not record the same failed commit twice", () => {
    const h = withEntries(hist(failed(1, "wi_a")), [failed(1, "wi_a")]);
    expect(h.entries).toHaveLength(1);
  });

  it("says in plain words how many times it tried and what failed", () => {
    const h = hist(failed(1, "wi_a"), failed(2, "wi_b"));
    const why = stopReason(h, failed(3, "wi_c"), 3);
    expect(why).toMatch(/^tried 3 times and none was merged/);
    expect(why).toContain("a direct sign-up still got a workspace");
    expect(why).toMatch(/Change the request, or ask it to try again/);
  });

  it("recognises the same promise failing for the same reason, not a different reason", () => {
    const h = hist(failed(1, "wi_a"));
    expect(repeatedFindings(h, [{ check: "promise-2", observed: "A direct sign-up  still got a workspace when the cap was FULL" }])).toHaveLength(1);
    expect(repeatedFindings(h, [{ check: "promise-2", observed: "the page crashed" }])).toHaveLength(0);
    expect(repeatedFindings(h, [{ check: "promise-3", observed: "a direct sign-up still got a workspace when the cap was full" }])).toHaveLength(0);
    expect(earlierFailures(hist(failed(1, "wi_a"), failed(2, "wi_b")))).toMatchObject([{ check: "promise-2", times_failed: 2 }]);
  });

  it("gives the next verifier the screen state and expected result from the prior finding", () => {
    const finding = {
      check: "The form holds its layout",
      route: "/settings, loading, 390x844",
      expected: "The panel stays the same width",
      observed: "The panel grew wider when the form loaded",
    };
    expect(earlierFailures(hist({ ...failed(1, "wi_a"), findings: [finding] }))).toEqual([
      { ...finding, times_failed: 1 },
    ]);
  });

  it("is filed under the issue, so a new work item finds it", () => {
    expect(requestKey({ id: "wi_a", source: { ref: "#120" } })).toBe(requestKey({ id: "wi_b", source: { ref: "#120" } }));
    expect(condense(hist())).toBeNull();
    expect(condense(hist(failed(1, "wi_a")))?.earlier[0]).toMatchObject({ what: "attempt_failed", failed_on: expect.stringContaining("promise-2") });
  });
});

describe("finishRun with a request's history (fix 7)", () => {
  beforeEach(() => {
    files.set(`work-items/${WI}.json`, JSON.stringify(item("running")));
    files.set(`live/${RUN}.json`, "{}");
  });
  const path = historyPath(requestKey({ id: WI, source: { ref: "#9" } }));

  it("a new work item on the same issue hands the builder what earlier work items learned", async () => {
    files.set(path, JSON.stringify(hist(failed(1, "wi_other"))));
    const { gh } = fakeGh([failing]);
    const r = await finishRun({ ...base, gh, attempt: 1, pr: 5 });
    expect(r.next).toBe("retry");
    const failures = JSON.parse(files.get(gateFailuresPath(WI))!);
    expect(failures.history).toHaveLength(1);
    expect(failures.history[0].findings[0].observed).toContain("direct sign-up");
    const saved = JSON.parse(files.get(path)!) as RequestHistory;
    expect(saved.entries.map((e) => e.work_item)).toEqual(["wi_other", WI]);
  });

  it("keeps more than the last three failures", async () => {
    files.set(path, JSON.stringify(hist(failed(1, "a", "p1", "o1"), failed(2, "b", "p2", "o2"), failed(3, "c", "p3", "o3"))));
    // Lift the limit, to see that nothing is cut to three.
    const { gh } = fakeGh([failing]);
    await finishRun({ ...base, gh, attempt: 1, pr: 5, requestAttempts: 9 });
    expect(JSON.parse(files.get(gateFailuresPath(WI))!).history).toHaveLength(3);
    const saved = JSON.parse(files.get(path)!) as RequestHistory;
    expect(saved.entries).toHaveLength(4);
  });

  it("stops a request that has failed the limit's number of times, whatever work item held the attempts", async () => {
    files.set(path, JSON.stringify(hist(failed(1, "wi_a"), failed(2, "wi_b"))));
    const { gh, sent, dispatched } = fakeGh([failing]);
    const r = await finishRun({ ...base, gh, attempt: 1, pr: 5 });
    expect(r.next).toBe("escalate");
    expect(r.reason).toMatch(/tried 3 times and none was merged/);
    expect(dispatched).toEqual([]);
    expect(JSON.parse(files.get(`work-items/${WI}.json`)!).status).toBe("escalated");
    const saved = JSON.parse(files.get(path)!) as RequestHistory;
    expect(saved.entries.at(-1)?.kind).toBe("stopped");
    expect(JSON.stringify(sent)).toContain("tried 3 times");
  });

  it("a higher limit from factory.yaml lets the request try again", async () => {
    files.set(path, JSON.stringify(hist(failed(1, "wi_a"), failed(2, "wi_b"))));
    const { gh } = fakeGh([failing]);
    expect((await finishRun({ ...base, gh, attempt: 1, pr: 5, requestAttempts: 4 })).next).toBe("retry");
  });

  it("marks nothing as repeated when the verifier found nothing that failed before", async () => {
    files.set(path, JSON.stringify(hist(failed(1, "wi_a"))));
    // The verifier's stored finding is read from its report; here only the gates failed, so nothing repeats.
    const { gh } = fakeGh([failing]);
    await finishRun({ ...base, gh, attempt: 1, pr: 5 });
    expect(JSON.parse(files.get(gateFailuresPath(WI))!).repeated_failures).toBeUndefined();
  });
});

describe("a closed PR is remembered by the request (fix 7)", () => {
  it("records who closed it and what they said", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify({ ...item("in_review"), pr: 5 }));
    files.set("ledger.json", JSON.stringify({ schema: "ledger/1", updated_at: "t", open: [{ work_item: WI, status: "in_review", pr: 5, fingerprint: `sha256:${"a".repeat(64)}` }], recent: [], merge_queue: [] }));
    const gh = {
      repo: "o/r",
      get: async (p: string) => (p.endsWith("/comments?per_page=100") ? [{ user: { login: "dana", type: "User" }, body: "The cap is still skipped." }] : { closed_by: { login: "dana", type: "User" } }),
    };
    await prClosed({ gh: gh as never, pr: 5, merged: false, now: "2026-11-21T00:00:00Z" });
    const saved = JSON.parse(files.get(historyPath(requestKey({ id: WI, source: { ref: "#9" } })))!) as RequestHistory;
    expect(saved.entries[0]).toMatchObject({ kind: "pr_closed", pr: 5 });
    expect(saved.entries[0]?.note).toBe("closed by dana, who wrote: The cap is still skipped.");
  });
});

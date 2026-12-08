import { describe, it, expect, vi, beforeEach } from "vitest";

// An in-memory data ref, as in budget-stop.test.ts.
const files = new Map<string, string>();
vi.mock("../src/lib/store.js", async (orig) => {
  const real = await orig<typeof import("../src/lib/store.js")>();
  class FactoryStore {
    data = {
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

const { failStep } = await import("../src/commands/run-lifecycle.js");
const ex = await import("../src/commands/explain-failure.js");
const { runRollup, stillBlocked } = await import("../src/commands/rollup.js");

const WI = "wi_01M94BDMZJY5F4E2EH8TRFCHR6";
const NOW = "2026-12-07T10:00:00Z";
const RUN = "47795291944";
const BILLING =
  "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings";

const item = {
  schema: "work-item/1", id: WI, created_at: "2026-12-07T09:00:00Z",
  source: { kind: "issue", ref: "#130", actor: "someone" }, trigger_class: "request", pipeline: "gardening",
  title: "Doc comments", body: "", priority: "normal", fingerprint: `sha256:${"a".repeat(64)}`,
  status: "running", runs: [], pr: null,
};

// What GitHub returned for run 47795291944: two jobs that never started.
const NEVER = { id: 9, name: "verifier / safe_outputs", conclusion: "failure", steps: [], runner_id: 0, runner_name: "", check_run_url: "https://api.github.com/repos/o/r/check-runs/5551212" };
const SKIPPED = { id: 8, name: "verifier / push", conclusion: "skipped", steps: [], runner_id: null, runner_name: null, check_run_url: "https://api.github.com/repos/o/r/check-runs/5551211" };
const RAN = { id: 7, name: "verifier / agent", conclusion: "failure", steps: [{ name: "Run agent", conclusion: "failure" }], runner_id: 3, runner_name: "GitHub Actions 3", check_run_url: "https://api.github.com/repos/o/r/check-runs/5551210" };

function fakeGh() {
  const sent: { method: string; path: string; body: unknown }[] = [];
  const gh = {
    repo: "o/r",
    get: async (path: string) => {
      if (path.endsWith("/check-runs/5551212/annotations")) return [{ message: BILLING }];
      if (path.includes("/comments")) return [];
      throw new Error(`unexpected GET ${path}`);
    },
    send: async (method: string, path: string, body: unknown) => {
      sent.push({ method, path, body });
      return {};
    },
  };
  const comments = () => sent.filter((s) => s.path.endsWith("/comments")).map((s) => (s.body as { body: string }).body).join("\n");
  return { gh: gh as never, sent, comments };
}

const says = (o: Record<string, unknown>): import("../src/commands/chief-of-staff.js").Complete => async () => ({ text: JSON.stringify(o), tokensIn: 1, tokensOut: 1 });
const stored = (p: string) => JSON.parse(files.get(p)!) as Record<string, unknown>;

beforeEach(() => {
  files.clear();
  files.set(`work-items/${WI}.json`, JSON.stringify(item));
});

describe("sorting a failed job by facts", () => {
  it("a job that never started is failure, no steps, no runner id, no runner name", () => {
    expect(ex.neverStarted(NEVER)).toBe(true);
  });
  it("a skipped job and a job that started and failed are not 'never started'", () => {
    expect(ex.neverStarted(SKIPPED)).toBe(false);
    expect(ex.neverStarted(RAN)).toBe(false);
    expect(ex.failedStepOf(RAN)).toBe("Run agent");
  });
  it("reads the check-run id as the last number of the url", () => {
    expect(ex.checkRunId(NEVER.check_run_url)).toBe(5551212);
    expect(ex.checkRunId(null)).toBeNull();
  });
});

describe("the explanation", () => {
  const evidence = { step: "verifier", never_started: [{ job: "x", github_said: BILLING }], failed_inside: [], recorded: null };
  it("accepts a complete answer and refuses an incomplete or invented one", () => {
    expect(ex.parseExplanation('{"cause":"c","who":"account","action":"a","clears_itself":false}')?.who).toBe("account");
    expect(ex.parseExplanation('{"cause":"c","who":"sandbox","action":"a","clears_itself":false}')).toBeNull();
    expect(ex.parseExplanation('{"cause":"","who":"you","action":"a","clears_itself":false}')).toBeNull();
    expect(ex.parseExplanation("not json")).toBeNull();
  });
  it("falls back to the facts, quoting GitHub, when the model cannot be reached or answers badly", async () => {
    for (const complete of [null, async () => null, async () => ({ text: "", tokensIn: 0, tokensOut: 0, error: "HTTP 500" }), async () => ({ text: "hm", tokensIn: 0, tokensOut: 0 })]) {
      const x = await ex.explainFailure(evidence, complete);
      expect(x.source).toBe("facts");
      expect(x.who).toBe("you");
      expect(x.cause).toContain(BILLING);
      expect(x.cause.toLowerCase()).not.toContain("sandbox");
    }
  });
  it("maps who onto the frozen kinds", () => {
    expect(ex.kindOfWho("account")).toBe("person");
    expect(ex.kindOfWho("you")).toBe("person");
    expect(ex.kindOfWho("wait")).toBe("other");
  });
});

describe("a step that failed", () => {
  const jobs = [NEVER, SKIPPED];
  it("a refused payment holds the request, blocks the repo and never says sandbox", async () => {
    const f = fakeGh();
    const complete = says({ cause: "GitHub won't start jobs: the account's payment failed", who: "account", action: "Fix it in Settings, Billing", clears_itself: false });
    const r = await failStep({ gh: f.gh, workItem: WI, step: "verifier", runId: RUN, now: NOW, jobs, complete });
    expect(r.action).toBe("requeued");
    const doc = stored(`work-items/${WI}.json`);
    expect(doc["status"]).toBe("queued");
    expect(doc["requeues"] ?? 0).toBe(0);
    expect(doc["blocked"]).toMatchObject({ kind: "person", who: "account", action: "Fix it in Settings, Billing" });
    expect(stored("blocks/repo.json")).toMatchObject({ who: "account", run: RUN });
    expect(f.comments()).toContain("payment failed");
    expect(f.comments().toLowerCase()).not.toContain("sandbox");
    expect(f.sent.some((s) => s.path.endsWith("/labels"))).toBe(false);
  });

  it("a rate limit inside a started job waits: this request only, no repo block, no retry count", async () => {
    const f = fakeGh();
    const complete = says({ cause: "The model provider is rate limiting us", who: "wait", action: "Nothing: it tries again later", clears_itself: true });
    await failStep({ gh: f.gh, workItem: WI, step: "triage", runId: "1", now: NOW, jobs: [RAN], complete });
    expect(stored(`work-items/${WI}.json`)["blocked"]).toMatchObject({ kind: "other", who: "wait" });
    expect(files.has("blocks/repo.json")).toBe(false);
    expect(f.comments()).toContain("waits and tries again by itself");
  });

  it("a failure the retry would clear is tried again, a limited number of times", async () => {
    const f = fakeGh();
    const complete = says({ cause: "A download timed out", who: "factory", action: "Try again", clears_itself: true });
    await failStep({ gh: f.gh, workItem: WI, step: "triage", runId: "1", now: NOW, jobs: [RAN], complete });
    const doc = stored(`work-items/${WI}.json`);
    expect(doc["status"]).toBe("queued");
    expect(doc["requeues"]).toBe(1);
    expect(doc["blocked"]).toBeUndefined();
    expect(doc["last_error"]).toBe("A download timed out");
  });

  it("an expired token held for you shows the one action", async () => {
    const f = fakeGh();
    const complete = says({ cause: "The model key was refused", who: "you", action: "Set a new key in Settings", clears_itself: false });
    await failStep({ gh: f.gh, workItem: WI, step: "triage", runId: "1", now: NOW, jobs: [RAN], complete });
    expect(stored(`work-items/${WI}.json`)["blocked"]).toMatchObject({ kind: "person", who: "you", action: "Set a new key in Settings" });
  });
});

describe("the repo-wide block", () => {
  it("is cleared by a job in another run, never by one in the run that saw the refusal", async () => {
    const f = fakeGh();
    await ex.setRepoBlock(f.gh, { reason: "r", action: "a", who: "account", run: RUN }, NOW);
    expect(await ex.clearRepoBlockOnStart(f.gh, RUN)).toBe(false);
    expect(files.has("blocks/repo.json")).toBe(true);
    expect(await ex.clearRepoBlockOnStart(f.gh, "999")).toBe(true);
    expect(files.has("blocks/repo.json")).toBe(false);
  });

  const queued = { id: "wi_1", pipeline: "gardening", status: "queued", priority: "normal", created_at: NOW } as never;
  const input = { now: NOW, runs: [], workItems: [queued], mergeQueue: [], runningRuns: 0, maxRuns: 3, pausedPipelines: [], windowDays: 7 };
  it("stops the rollup from starting new work, and lets it start again once cleared", () => {
    expect(runRollup({ ...input, repoBlocked: true }).dispatch).toEqual([]);
    expect(runRollup(input).dispatch).toEqual(["wi_1"]);
  });
  it("a hold that only time clears ends by itself", () => {
    expect(stillBlocked({ who: "wait", since: "2026-12-07T09:55:00Z" }, NOW)).toBe(true);
    expect(stillBlocked({ who: "wait", since: "2026-12-07T09:00:00Z" }, NOW)).toBe(false);
    expect(stillBlocked({ who: "you", since: "2026-12-01T09:00:00Z" }, NOW)).toBe(true);
    expect(stillBlocked(undefined, NOW)).toBe(false);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

const files = new Map<string, string>();
vi.mock("../src/lib/store.js", async (orig) => {
  const real = await orig<typeof import("../src/lib/store.js")>();
  class FactoryStore {
    data = {
      list: async (p: string) => [...files.keys()].filter((k) => k.startsWith(p)),
      readJson: async (p: string): Promise<unknown> => (files.has(p) ? (JSON.parse(files.get(p)!) as unknown) : null),
      updateJson: async (p: string, step: (c: unknown) => { next: unknown; result: unknown }) => {
        const r = step(files.has(p) ? JSON.parse(files.get(p)!) : null);
        if (r.next !== null) files.set(p, JSON.stringify(r.next));
        return r.result;
      },
    };
    async get<T>(p: string): Promise<T | null> {
      return files.has(p) ? (JSON.parse(files.get(p)!) as T) : null;
    }
  }
  return { ...real, FactoryStore };
});
const { dispatchRun } = await import("../src/commands/dispatch-run.js");

const WI = "wi_01M94YQ5ABCDEFGHJKMNPQRSTV";
const gh = (sent: string[], fail = false) =>
  ({
    repo: "o/r",
    get: async () => ({ workflow_runs: [] }),
    dispatchWorkflow: async (_w: string, _r: unknown, i: Record<string, string>) => {
      if (fail) throw new Error("rate limit");
      sent.push(JSON.stringify(i));
    },
  }) as never;
const item = (status: string) => files.set(`work-items/${WI}.json`, JSON.stringify({ schema: "work-item/1", id: WI, status }));

beforeEach(() => files.clear());

describe("the one dispatcher (FEEDBACK_V3 16.2)", () => {
  it("sends nothing for an item that is no longer queued (the rejected #88 entry)", async () => {
    item("rejected");
    const sent: string[] = [];
    const r = await dispatchRun({ gh: gh(sent), workItem: WI, now: "2026-12-06T06:04:06Z", readAttempts: 1 });
    expect(r).toMatchObject({ sent: false });
    expect(sent).toEqual([]);
  });

  it("sends nothing for an item that is not on the data ref", async () => {
    const sent: string[] = [];
    expect((await dispatchRun({ gh: gh(sent), workItem: WI, readAttempts: 1 })).sent).toBe(false);
    expect(sent).toEqual([]);
  });

  it("a requeued item that has an open PR continues on it instead of opening another (F5)", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify({ schema: "work-item/1", id: WI, status: "queued", pr: 9 }));
    const sent: string[] = [];
    const g = {
      repo: "o/r",
      get: async () => ({ workflow_runs: [] }),
      pull: async () => ({ number: 9, state: "open", draft: true, head: { ref: "factory/x-1", sha: "s", repo: null }, mergeable_state: "clean" }),
      dispatchWorkflow: async (_w: string, _r: unknown, i: Record<string, string>) => void sent.push(JSON.stringify(i)),
    } as never;
    await dispatchRun({ gh: g, workItem: WI, now: "2026-12-06T06:04:08Z" });
    expect(JSON.parse(sent[0]!)).toMatchObject({ pr_number: "9" });
  });

  it("an item whose earlier PR is closed gets no pr_number, so a new PR is opened (F5)", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify({ schema: "work-item/1", id: WI, status: "queued", pr: 9 }));
    const sent: string[] = [];
    const g = {
      repo: "o/r",
      get: async () => ({ workflow_runs: [] }),
      pull: async () => ({ number: 9, state: "closed", draft: true, head: { ref: "factory/x-1", sha: "s", repo: null } }),
      dispatchWorkflow: async (_w: string, _r: unknown, i: Record<string, string>) => void sent.push(JSON.stringify(i)),
    } as never;
    await dispatchRun({ gh: g, workItem: WI, now: "2026-12-06T06:04:08Z" });
    expect(JSON.parse(sent[0]!)).not.toHaveProperty("pr_number");
  });

  it("two callers racing for one item send one run", async () => {
    item("queued");
    const sent: string[] = [];
    const g = gh(sent);
    const now = "2026-12-06T06:04:08Z";
    const a = await dispatchRun({ gh: g, workItem: WI, now });
    const b = await dispatchRun({ gh: g, workItem: WI, now });
    expect([a.sent, b.sent]).toEqual([true, false]);
    expect(sent).toHaveLength(1);
  });

  it("a different attempt of the same item is a different dispatch", async () => {
    item("running");
    const sent: string[] = [];
    const g = gh(sent);
    const now = "2026-12-06T06:04:08Z";
    await dispatchRun({ gh: g, workItem: WI, now, allow: ["running"], liveOk: true, inputs: { attempt: "2" } });
    await dispatchRun({ gh: g, workItem: WI, now, allow: ["running"], liveOk: true, inputs: { attempt: "3" } });
    expect(sent).toHaveLength(2);
  });

  it("an item whose run is live is not sent again", async () => {
    item("queued");
    files.set("live/run_x.json", JSON.stringify({ work_item: WI, started_at: "2026-12-06T06:04:00Z" }));
    const sent: string[] = [];
    const r = await dispatchRun({ gh: gh(sent), workItem: WI, now: "2026-12-06T06:04:08Z" });
    expect(r.sent).toBe(false);
  });

  it("a send that fails releases its claim, so the next caller can try", async () => {
    item("queued");
    const now = "2026-12-06T06:04:08Z";
    await expect(dispatchRun({ gh: gh([], true), workItem: WI, now })).rejects.toThrow("rate limit");
    const sent: string[] = [];
    expect((await dispatchRun({ gh: gh(sent), workItem: WI, now })).sent).toBe(true);
  });

  it("a blocked item is never sent, so a held request is not started again every minute", async () => {
    files.set(`work-items/${WI}.json`, JSON.stringify({ schema: "work-item/1", id: WI, status: "queued", blocked: { kind: "settings", reason: "3 settings are waiting", action: "decide them", since: "2026-12-06T06:00:00Z" } }));
    const sent: string[] = [];
    const r = await dispatchRun({ gh: gh(sent), workItem: WI, now: "2026-12-06T06:04:08Z", readAttempts: 1 });
    expect(r.sent).toBe(false);
    expect((await dispatchRun({ gh: gh(sent), workItem: WI, now: "2026-12-06T06:04:08Z", readAttempts: 1, ignoreBlocked: true })).sent).toBe(true);
  });
});

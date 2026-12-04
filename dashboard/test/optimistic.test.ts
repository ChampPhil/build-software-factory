import { describe, expect, it } from "vitest";
import { isConfirmed, runAction, sweep, type HeldData } from "../lib/optimistic";

const data = (over: Partial<HeldData> = {}): HeldData => ({ pulls: [], issues: [], open: [], pendingCandidates: [], ...over });

const deps = () => {
  const said: string[] = [];
  const held = new Set<string>();
  let refreshed = 0;
  return { said, held, get refreshed() { return refreshed; }, say: (t: string) => said.push(t), refresh: () => { refreshed++; }, hold: (k: string) => held.add(k), release: (k: string) => held.delete(k) };
};

describe("runAction", () => {
  it("holds the key at once, says Saving then the result, and keeps the hold until the records confirm", async () => {
    const d = deps();
    const ok = await runAction(async () => undefined, "Merged.", d, "pr-gone:5", String);
    expect(ok).toBe(true);
    expect(d.held.has("pr-gone:5")).toBe(true);
    expect(d.said).toEqual(["Saving…", "Merged."]);
    expect(d.refreshed).toBe(1);
  });
  it("releases the hold and names the reason when it fails", async () => {
    const d = deps();
    const ok = await runAction(async () => { throw new Error("403"); }, "Merged.", d, "pr-gone:5", (e) => (e as Error).message);
    expect(ok).toBe(false);
    expect(d.held.has("pr-gone:5")).toBe(false);
    expect(d.said).toEqual(["Saving…", "Could not do that: 403"]);
  });
  it("puts the outcome in the place of Saving…, so the two never show side by side", async () => {
    const slots: (string | undefined)[] = [];
    const d = { ...deps(), say: (_t: string, slot?: string) => { slots.push(slot); } };
    await runAction(async () => undefined, "Answered.", d, "answered:wi_1", String);
    await runAction(async () => { throw new Error("x"); }, "Merged.", d, undefined, String);
    expect(slots[0]).toBeDefined();
    expect(slots[1]).toBe(slots[0]);
    expect(slots[3]).toBe(slots[2]);
    expect(slots[2]).not.toBe(slots[0]);
  });
  it("works with no key at all", async () => {
    const d = deps();
    expect(await runAction(async () => undefined, "Done.", d, undefined, String)).toBe(true);
    expect(d.held.size).toBe(0);
  });
});

describe("isConfirmed", () => {
  it("a merged or closed PR is confirmed when it leaves the open list", () => {
    expect(isConfirmed("pr-gone:5", data({ pulls: [{ number: 5 }] }))).toBe(false);
    expect(isConfirmed("pr-gone:5", data({ pulls: [{ number: 6 }] }))).toBe(true);
  });
  it("never counts data that has not loaded", () => {
    expect(isConfirmed("pr-gone:5", data({ pulls: null }))).toBe(false);
    expect(isConfirmed("issue-gone:5", data({ issues: null }))).toBe(false);
  });
  it("a closed issue leaves the open list", () => {
    expect(isConfirmed("issue-gone:9", data({ issues: [{ number: 9, labels: [] }] }))).toBe(false);
    expect(isConfirmed("issue-gone:9", data())).toBe(true);
  });
  it("an accepted issue shows the label", () => {
    expect(isConfirmed("issue-accepted:9", data({ issues: [{ number: 9, labels: [] }] }))).toBe(false);
    expect(isConfirmed("issue-accepted:9", data({ issues: [{ number: 9, labels: [{ name: "factory:accept" }] }] }))).toBe(true);
  });
  it("an answer is confirmed when the request stops waiting on one", () => {
    expect(isConfirmed("answered:wi_1", data({ open: [{ work_item: "wi_1", status: "needs_info" }] }))).toBe(false);
    expect(isConfirmed("answered:wi_1", data({ open: [{ work_item: "wi_1", status: "queued" }] }))).toBe(true);
  });
  it("a decided rule is no longer pending", () => {
    expect(isConfirmed("candidate-decided:c1", data({ pendingCandidates: ["c1"] }))).toBe(false);
    expect(isConfirmed("candidate-decided:c1", data({ pendingCandidates: [] }))).toBe(true);
  });
});

describe("sweep", () => {
  it("never takes an action back for time alone: after ten minutes it only says the factory is slow", () => {
    const held = { "pr-gone:5": 0 };
    const still = data({ pulls: [{ number: 5 }] });
    expect(sweep(held, 60_000, still)).toEqual({ held, slow: [] });
    expect(sweep(held, 10 * 60_000, still)).toEqual({ held, slow: ["pr-gone:5"] });
    expect(sweep(held, 60 * 60_000, still).held).toEqual(held);
  });
  it("drops a confirmed key silently", () => {
    expect(sweep({ "pr-gone:5": 0 }, 5_000, data())).toEqual({ held: {}, slow: [] });
  });
});

describe("every action on a request shows done at once", () => {
  it("retry and drop are confirmed by the ledger, not by time", () => {
    const d = (open: { work_item: string; status: string }[]) => data({ open });
    expect(isConfirmed("retry:wi_1", d([{ work_item: "wi_1", status: "escalated" }]))).toBe(false);
    expect(isConfirmed("retry:wi_1", d([{ work_item: "wi_1", status: "queued" }]))).toBe(true);
    expect(isConfirmed("dropped:wi_1", d([{ work_item: "wi_1", status: "queued" }]))).toBe(false);
    expect(isConfirmed("dropped:wi_1", d([]))).toBe(true);
  });

  it("each call that changes a request, a pull request or an issue holds a key, so the page changes before GitHub answers", async () => {
    const fs = await import("node:fs");
    const { readFileSync, readdirSync, statSync } = { readFileSync: (p: string, e: "utf8") => fs.readFileSync(p, e), readdirSync: (p: string) => fs.readdirSync(p), statSync: (p: string) => fs.statSync(p) };
    const path = await import("node:path");
    const join = (...a: string[]) => path.join(...a);
    const root = join(__dirname, "..");
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith(".tsx")) files.push(p);
      }
    };
    walk(join(root, "app"));
    walk(join(root, "components"));
    const CHANGES = /act\(\(\) => client\.(retryRequest|dropRequests|mergePull|closePull|decideCandidate|setIssueState)\(/;
    const missing: string[] = [];
    for (const f of files) {
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (!CHANGES.test(line)) return;
        // The call and its arguments can wrap: read to the end of the statement.
        const stmt = lines.slice(i, i + 4).join(" ");
        if (!/,\s*`[a-z-]+:\$\{[^}]+\}`\s*\)/.test(stmt) && !/,\s*"[a-z-]+:[^"]+"\s*\)/.test(stmt)) missing.push(`${f.slice(root.length + 1)}:${i + 1}`);
      });
    }
    expect(missing).toEqual([]);
  });
});

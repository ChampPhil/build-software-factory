import { describe, it, expect } from "vitest";
import { prKind, checkApplies, SANDBOX_LABEL } from "../src/lib/pr-kind.js";
import { sweepExpiredChecks, CHECK_EXPIRY_MS } from "../src/commands/sweep.js";

describe("what kind of pull request this is", () => {
  it("knows an amendment by its label, and by its branch when it predates the label", () => {
    expect(prKind({ headRef: "anything", labels: [SANDBOX_LABEL], authorIsBot: true })).toBe("sandbox_amendment");
    expect(prKind({ headRef: "factory/setup-123", labels: [], authorIsBot: true })).toBe("sandbox_amendment");
    expect(prKind({ headRef: "factory/setup-123", labels: [], authorIsBot: true, setupFinished: false })).toBe("setup");
    expect(prKind({ headRef: "factory/setup", labels: [], authorIsBot: false, setupFinished: false })).toBe("setup");
    expect(prKind({ headRef: "factory/setup-123", labels: [], authorIsBot: false })).toBe("other");
  });

  it("knows a settings change, a work item's pipeline, and anything else", () => {
    expect(prKind({ headRef: "factory-settings/x", labels: ["factory:settings"], authorIsBot: false })).toBe("settings");
    expect(prKind({ headRef: "factory/feat/x", labels: [], authorIsBot: true, pipeline: "hardening" })).toBe("hardening");
    expect(prKind({ headRef: "feature/x", labels: [], authorIsBot: false })).toBe("other");
  });

  it("says a report check does not apply to a settings change rather than failing it", () => {
    expect(checkApplies("settings", "pr-report")).toMatchObject({ applies: false });
    expect(checkApplies("product_work", "pr-report")).toEqual({ applies: true });
  });
});

describe("no factory check waits for good", () => {
  it("hands a check still in progress past the expiry to a person, and leaves fresh or finished ones", async () => {
    const now = "2026-12-03T20:00:00Z";
    const old = new Date(Date.parse(now) - CHECK_EXPIRY_MS - 60_000).toISOString();
    const fresh = new Date(Date.parse(now) - 60_000).toISOString();
    const patched: { path: string; body: { conclusion: string; output: { title: string } } }[] = [];
    const gh = {
      repo: "o/r",
      get: async (path: string) => {
        if (path.startsWith("repos/o/r/pulls?")) return [{ number: 18, state: "open", draft: false, updated_at: now, labels: [], head: { sha: "abc" }, html_url: "https://x/18" }];
        return {
          check_runs: [
            { id: 1, name: "factory/policy", status: "in_progress", started_at: old, output: { title: "Awaiting your approval" } },
            { id: 2, name: "factory/pr-report", status: "in_progress", started_at: old, output: { title: "Waiting for the verifier" } },
            { id: 3, name: "factory/pr-report", status: "completed", started_at: fresh },
            { id: 4, name: "factory/gates", status: "in_progress", started_at: fresh },
            { id: 5, name: "ci", status: "in_progress", started_at: old },
          ],
        };
      },
      send: async (_m: string, path: string, body: never) => {
        patched.push({ path, body });
        return {};
      },
    } as never;
    const done = await sweepExpiredChecks({ gh, now });
    expect(patched.map((p) => p.path)).toEqual(["repos/o/r/check-runs/1"]);
    expect(patched[0]!.body.conclusion).toBe("action_required");
    expect(patched[0]!.body.output.title).toMatch(/Awaiting your approval/);
    expect(done).toHaveLength(1);
  });
});

describe("a sandbox amendment main already satisfies is closed", () => {
  it("compares what two recipes provide, not when they were trialled", async () => {
    const { recipeOf, sweepUnneededAmendments } = await import("../src/commands/sweep.js");
    const a = { tier: "renders", egress: ["x.com"], frozen_at: "1", trial: { at: "2" }, env: [{ name: "A", kind: "self", value: "1" }] };
    const b = { ...a, frozen_at: "9", trial: { at: "7" } };
    expect(JSON.stringify(recipeOf(a))).toBe(JSON.stringify(recipeOf(b)));
    const same = JSON.stringify(a);
    const sent: string[] = [];
    const gh = {
      repo: "o/r",
      get: async () => [
        { number: 18, state: "open", draft: false, updated_at: "t", labels: [{ name: "factory:sandbox" }], head: { sha: "h", ref: "factory/setup-1" }, user: { login: "factory[bot]", type: "Bot" } },
        { number: 19, state: "open", draft: false, updated_at: "t", labels: [], head: { sha: "h2", ref: "feature/x" }, user: { login: "me", type: "User" } },
      ],
      defaultBranch: async () => "main",
      fileAtRef: async (_p: string, ref: string) => (ref === "main" ? JSON.stringify(b) : same),
      send: async (m: string, p: string) => {
        sent.push(`${m} ${p}`);
        return {};
      },
    } as never;
    const done = await sweepUnneededAmendments({ gh, now: "t" });
    expect(done).toEqual(["#18: closed, main's sandbox already has what it adds"]);
    expect(sent).toContain("PATCH repos/o/r/pulls/18");
  });
});

describe("an amendment PR says what it changes in one line", () => {
  it("counts new hosts, new secrets and services, and the tier its boot reached", async () => {
    const { amendmentSummary } = await import("../src/commands/sandbox-land.js");
    const main = { tier: "renders", egress: ["a.com"], env: [{ name: "K", kind: "test_mode", secret: "S1", why: "" }], services: [] } as never;
    const cand = { tier: "renders", egress: ["a.com", "b.com", "c.com"], env: [{ name: "K", kind: "test_mode", secret: "S1", why: "" }], services: [{ name: "db" }] } as never;
    expect(amendmentSummary(main, cand, "https://run/1")).toBe("adds 2 outbound hosts; no new secrets; adds 1 service; its boot reached renders (main: renders) (https://run/1)");
  });
});

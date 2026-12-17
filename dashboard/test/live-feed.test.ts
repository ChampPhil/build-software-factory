/**
 * The pages read the runner's live document and nothing else. These tests feed a snapshot from the
 * runner's real publisher into the dashboard's mapping, so the two cannot drift apart again.
 */
import { describe, expect, it, vi } from "vitest";
import { LivePublisher } from "../../runner/src/live/live-publisher";
import { bad, freshness, liveFile } from "../lib/live";
import { repairView } from "../lib/sandbox-repair";
import { trajectoryLinks } from "../lib/run-history";
import { pathFor, stationName, stepName, trailAt } from "../lib/view";
import { demoFetch } from "../lib/demo";
import { DEMO_REPO, DEMO_TOKEN } from "../lib/demo";
import { GitHubClient } from "../lib/github";

const publisher = () => new LivePublisher({
  gh: { repo: "o/r", send: vi.fn(async () => ({ sha: "a" })) } as never,
  id: "run_1", kind: "work", workItem: "wi_1", pipeline: "gardening", budgetUsd: 4, actionsRunId: 7,
});

describe("the live feed", () => {
  it("shows what the runner's own publisher writes", async () => {
    const live = publisher();
    live.setStage("Building, try 2 of 3", 2, 3, "build");
    live.pushLine({ at: "2026-01-01T00:00:01Z", kind: "tool", tool: "Edit", text: "Edit: src/a.ts" }, 0.4);
    live.pushLine({ at: "2026-01-01T00:00:02Z", kind: "text", text: "Now running the tests." }, 0.5);
    const doc = live.snapshot();
    const file = liveFile(doc);
    expect(file).toMatchObject({ run: "run_1", work_item: "wi_1", pipeline: "gardening", step: "build", attempt: 2, of: 3, cost_usd_so_far: 0.5, actions_run: 7 });
    expect(file.started_at).toBe(doc.started_at);
    expect(file.feed?.lines.map((l) => l.text)).toEqual(["Building, try 2 of 3", "Edit: src/a.ts", "Now running the tests."]);
    expect(trailAt(file.step)).toBe(1);
    await live.close();
  });

  it("lights a step for every step the runner names, in plain words", () => {
    expect(pathFor("product_work").map((s) => stationName(s))).toEqual(["Start sandbox", "Build", "Check"]);
    for (const step of ["sandbox", "build", "check"] as const) {
      expect(trailAt(step)).toBeGreaterThanOrEqual(0);
      expect(stepName(step)).not.toBe(step);
    }
  });

  it("calls an error a failure and a silent run quiet", () => {
    expect(bad({ at: "", kind: "error", text: "Budget cap reached" })).toBe(true);
    expect(freshness("2026-01-01T00:00:00Z", Date.parse("2026-01-01T00:05:00Z"))).toBe("quiet");
  });

  it("reads the demo's runs through the same client the real pages use, and only rereads what moved", async () => {
    let now = 1_000_000_000_000;
    const fetched: string[] = [];
    const inner = demoFetch(() => now);
    const client = new GitHubClient({ token: DEMO_TOKEN, repo: DEMO_REPO }, ((url: string, init?: RequestInit) => {
      fetched.push(String(url));
      return inner(url, init);
    }) as typeof fetch);
    const first = await client.listLiveStreams();
    expect(first.map((d) => d.schema)).toEqual(["live/2", "live/2"]);
    fetched.length = 0;
    await client.listLiveStreams();
    expect(fetched.filter((u) => u.includes("status.json"))).toEqual([]);
    now += 6_000;
    await client.listLiveStreams();
    expect(fetched.some((u) => u.includes("status.json"))).toBe(true);
  });
});

describe("a sandbox repair on a request", () => {
  const item = { waiting: "Fixing now, try 1 of 3.", blocked_reason: null };
  it("is calm while it works and when it is fixed", () => {
    expect(repairView({ ...item, status: "queued", repair: { state: "fixing", attempt: 1, of: 3 } })).toMatchObject({ state: "fixing", text: item.waiting });
    expect(repairView({ ...item, status: "queued", repair: { state: "fixed", attempt: 1, of: 3 } })?.title).toBe("Sandbox fixed");
  });
  it("says it gave up only once it has, and stops saying anything when the request moves on", () => {
    const gave = { waiting: null, blocked_reason: "Why, and what to do.", repair: { state: "gave_up", attempt: 3, of: 3 } } as const;
    expect(repairView({ ...gave, status: "escalated" })).toMatchObject({ state: "gave_up", text: "Why, and what to do." });
    expect(repairView({ ...gave, status: "running" })).toBeNull();
    expect(repairView({ ...item, status: "running", repair: { state: "fixed", attempt: 1, of: 3 } })).toBeNull();
  });
});

describe("a finished run's history", () => {
  it("lists what each agent did", () => {
    expect(trajectoryLinks({ attempts: [{ attempt: 1, trajectories: { builder: "a", verifier: "b" } }] })).toEqual([
      { path: "a", label: "Build, try 1", attempt: 1, role: "builder" }, { path: "b", label: "Check, try 1", attempt: 1, role: "verifier" },
    ]);
    expect(trajectoryLinks({ schema: "run/1" })).toEqual([]);
  });
});

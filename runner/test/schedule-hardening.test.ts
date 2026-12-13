import { describe, it, expect } from "vitest";
import { capturedSince, recentFactoryPushes, recentPrComments, scheduledBody } from "../src/commands/schedule-hardening.js";
import type { GitHub } from "../src/lib/github.js";
import type { HookSaidRecord } from "../src/lib/store.js";

const run = (id: string, at: string[]) => ({ id, human_corrections: at.map((a, i) => ({ at: a, by: "p", kind: "review_comment", text: `fix ${i}` })) });
const said = (at: string, text: string, extra: Partial<HookSaidRecord> = {}): HookSaidRecord => ({ at, agent: "claude-code", who: "p", text, ...extra });

describe("scheduled hardening reads what was captured since its last run (FEEDBACK_V3 cause 2)", () => {
  it("returns only statements newer than the last run, oldest first, across runs", () => {
    const runs = [run("r1", ["2026-12-02T10:00:00Z", "2026-12-04T10:00:00Z"]), run("r2", ["2026-12-03T10:00:00Z"])];
    expect(capturedSince(runs, [], "2026-12-02T10:00:00Z").map((c) => c.at)).toEqual(["2026-12-03T10:00:00Z", "2026-12-04T10:00:00Z"]);
    expect(capturedSince(runs, [], null)).toHaveLength(3);
    expect(capturedSince([], [], null)).toEqual([]);
  });

  it("writes one body for the whole batch, redacted, with where each came from", () => {
    const body = scheduledBody(capturedSince([run("r1", ["2026-12-02T10:00:00Z"])], [], null));
    expect(body).toMatch(/^1 statement from people/);
    expect(body).toContain("(run r1)");
  });

  it("merges what the hook recorded in with what runs captured, by time", () => {
    const runs = [run("r1", ["2026-12-02T10:00:00Z"])];
    const hookSaid = [said("2026-12-03T10:00:00Z", "no, don't mock the database")];
    const merged = capturedSince(runs, hookSaid, null);
    expect(merged.map((c) => c.at)).toEqual(["2026-12-02T10:00:00Z", "2026-12-03T10:00:00Z"]);
    // A hook-said entry is not evidence for any run.
    expect(merged[1]!.run).toBeUndefined();
    expect(merged[1]!.kind).toBe("claude-code local session");
  });

  it("only keeps a hook-said entry newer than the cutoff, same as a run's", () => {
    const hookSaid = [said("2026-12-01T10:00:00Z", "old"), said("2026-12-03T10:00:00Z", "new")];
    expect(capturedSince([], hookSaid, "2026-12-02T10:00:00Z").map((c) => c.text)).toEqual(["new"]);
  });

  it("carries the agent's own prior turn along with what was said, when there was one to read", () => {
    const hookSaid = [said("2026-12-03T10:00:00Z", "no, use the real client", { priorTurn: "I'll mock the database client for this test." })];
    const body = scheduledBody(capturedSince([], hookSaid, null));
    expect(body).toContain("no, use the real client");
    expect(body).toContain("I'll mock the database client for this test.");
    // Nothing a person said to the hook is evidence tied to a run.
    expect(body).not.toContain("(run ");
  });
});

it("reads human comments from pull requests outside factory runs", async () => {
  const since = "2026-12-03T10:00:00Z";
  const expected = { body: "Check the empty state as well.", html_url: "https://github.com/o/r/pull/102#issuecomment-5", updated_at: since, user: { login: "p", type: "User" } };
  const gh = { repo: "o/r", get: async (path: string) => path.includes("/issues/comments") ? [expected, { ...expected, html_url: "https://github.com/o/r/issues/103#issuecomment-6" }] : [{ ...expected, user: { login: "factory[bot]", type: "Bot" } }] } as unknown as GitHub;
  expect(await recentPrComments(gh, since)).toEqual([{ at: since, by: "p", kind: "pull request comment", text: expected.body, url: expected.html_url }]);
});

it("reads human pushes to factory branches before any pull request exists", async () => {
  const since = "2026-12-03T10:00:00Z";
  const at = "2026-12-03T11:00:00Z";
  const before = "a".repeat(40);
  const head = "b".repeat(40);
  const event = { type: "PushEvent", created_at: at, actor: { login: "p" }, payload: { ref: "refs/heads/factory/fix-logs", before, head } };
  const comparisons: string[] = [];
  const gh = {
    repo: "o/r",
    get: async (path: string) => {
      if (path.includes("/events?")) return [
        event, { ...event, created_at: since },
        { ...event, actor: { login: "factory[bot]" } },
        { ...event, payload: { ...event.payload, ref: "refs/heads/main" } },
      ];
      comparisons.push(path);
      return { commits: [{ commit: { message: "Keep failures in the logs\nDetails" } }], files: [{ filename: "src/log.ts" }] };
    },
  } as unknown as GitHub;
  expect(await recentFactoryPushes(gh, since)).toEqual([{
    at, by: "p", kind: "human push",
    text: "Pushed to factory/fix-logs. Keep failures in the logs Files changed: src/log.ts",
    url: `https://github.com/o/r/compare/${before}...${head}`,
  }]);
  expect(comparisons).toEqual([`repos/o/r/compare/${before}...${head}`]);
});

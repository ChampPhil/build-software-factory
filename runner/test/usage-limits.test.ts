import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  GROWING_GAPS_HOURS, genericLimit, limitFromText, parseAntigravityLimit, parseClaudeLimit, parseCodexLimit, parseCopilotLimit,
  parseResetClock, pausedSentence, resumeAt,
} from "../src/harness/limits.js";
import { decidePause, dueAt, MAX_PAUSE_HITS, stopReason } from "../src/work/pause.js";
import { plainReason } from "../src/work/reasons.js";
import { diffStatAgainst, findStackedOn, retargetChildren, sameStat } from "../src/work/stack.js";
import { failingWorkflowName, isFactoryCheckName } from "../src/commands/check-pr.js";
import { BootError } from "../src/sandbox/boot.js";
import { LivePublisher } from "../src/live/live-publisher.js";
import { assertValid } from "../src/lib/schema.js";
import type { GitHub } from "../src/lib/github.js";

// Made-up tool output only. Nothing here names a real repository or product.
const NOW = new Date("2026-03-10T10:00:00Z");

describe("a usage limit is read from each tool's own output", () => {
  it("claude: the stream notice gives the exact reset, and says which kind of limit it is", () => {
    const resetsAt = Math.floor(Date.parse("2026-03-10T15:00:00Z") / 1000);
    const l = parseClaudeLimit({ rejected: { resetsAt, rateLimitType: "five_hour" } }, "", NOW);
    expect(l).toEqual({ resetsAt: "2026-03-10T15:00:00.000Z", kind: "window" });
  });
  it("claude: with no stream notice, the words alone are enough", () => {
    expect(parseClaudeLimit({}, "You've hit your limit · resets 3pm (UTC)", NOW)?.resetsAt).toBe("2026-03-10T15:00:00.000Z");
    expect(parseClaudeLimit({ resultError: { status: 429, text: "slow down" } }, "", NOW)?.kind).toBe("burst");
    expect(parseClaudeLimit({}, "all good", NOW)).toBeNull();
  });
  it("codex: reads the time in the message, and finds none when the message has none", () => {
    expect(parseCodexLimit("You've hit your usage limit. Try again at 3:04 PM.", new Date("2026-03-10T10:00:00Z"))?.kind).toBe("window");
    expect(parseCodexLimit("You've hit your usage limit.", NOW)).toEqual({ resetsAt: null, kind: "window" });
    expect(parseCodexLimit("hello", NOW)).toBeNull();
  });
  it("copilot: the monthly allowance resets on the first of the next month, a burst has no such time", () => {
    expect(parseCopilotLimit("You have exceeded your premium request allowance", NOW)).toEqual({ resetsAt: "2026-04-01T00:00:00.000Z", kind: "window" });
    expect(parseCopilotLimit("Too many requests", NOW)?.kind).toBe("burst");
  });
  it("antigravity: tells per-minute from per-day quotas and reads a wait time", () => {
    expect(parseAntigravityLimit("429 RESOURCE_EXHAUSTED PerMinute", NOW)?.kind).toBe("burst");
    const daily = parseAntigravityLimit("429 RESOURCE_EXHAUSTED quota PerDay", NOW);
    expect(daily?.kind).toBe("window");
    expect(Date.parse(daily!.resetsAt!)).toBeGreaterThan(NOW.getTime());
    const waited = parseAntigravityLimit("Quota exceeded. Your quota will reset after 2h 30m", NOW);
    expect(Date.parse(waited!.resetsAt!) - NOW.getTime()).toBe(150 * 60_000);
  });
  it("every driver falls back to the shared reader, and plain text is never a limit", () => {
    for (const d of ["claude-code", "codex", "copilot", "antigravity"] as const) {
      expect(limitFromText(d, "usage limit reached, resets 3pm (UTC)", NOW)).not.toBeNull();
      expect(limitFromText(d, "the build finished fine", NOW)).toBeNull();
    }
    expect(genericLimit("nothing here", NOW)).toBeNull();
  });
  it("reads clock times in a named zone", () => {
    expect(parseResetClock("resets 3pm (America/New_York)", NOW)).toBe("2026-03-10T19:00:00.000Z");
  });
});

describe("when to try again", () => {
  it("uses the tool's time plus a minute, a short wait for a first burst, then growing gaps", () => {
    expect(resumeAt({ resetsAt: "2026-03-10T15:00:00.000Z" }, 1, NOW)).toBe("2026-03-10T15:01:00.000Z");
    expect(resumeAt({ resetsAt: null, kind: "burst" }, 1, NOW)).toBe("2026-03-10T10:10:00.000Z");
    const gaps = [1, 2, 3, 4, 5].map((h) => Date.parse(resumeAt({ resetsAt: null, kind: "window" }, h, NOW)) - NOW.getTime());
    expect(gaps.map((g) => g / 3600_000)).toEqual([1, 2, 4, 8, 8]);
    expect(GROWING_GAPS_HOURS).toEqual([1, 2, 4, 8]);
  });
  it("says one plain sentence", () => {
    const s = pausedSentence("claude-code", "2026-03-10T15:01:00.000Z", NOW);
    expect(s).toMatch(/^Claude's usage limit was reached\. The factory carries on by itself when it resets \(/);
  });
});

describe("waiting is bounded", () => {
  const limit = { resetsAt: null, kind: "window" as const };
  it("counts hits, and progress starts the count again", () => {
    const a = decidePause({ prev: undefined, limit, driver: "codex", progressed: false, now: NOW });
    expect(a.kind === "pause" && a.paused.hits).toBe(1);
    const b = decidePause({ prev: a.kind === "pause" ? a.paused : undefined, limit, driver: "codex", progressed: false, now: NOW });
    expect(b.kind === "pause" && b.paused.hits).toBe(2);
    const c = decidePause({ prev: b.kind === "pause" ? b.paused : undefined, limit, driver: "codex", progressed: true, now: NOW });
    expect(c.kind === "pause" && c.paused.hits).toBe(1);
  });
  it("stops after five hits and after a day, with one plain message that names the cause and one next step", () => {
    const five = stopReason("copilot", MAX_PAUSE_HITS, NOW.toISOString(), NOW)!;
    expect(five).toMatch(/Copilot's usage limit/);
    expect(five).toMatch(/One thing to do/);
    const late = stopReason("copilot", 2, "2026-03-08T00:00:00Z", NOW)!;
    expect(late).toMatch(/more than a day/);
    expect(stopReason("copilot", 2, NOW.toISOString(), NOW)).toBeNull();
    for (const text of [five, late]) expect(text).not.toMatch(/[`*_#]|429|exit code/);
  });
  it("is due at its time, or on the growing gaps when it has no time", () => {
    const paused = { until: "2026-03-10T12:00:00.000Z", reason_plain: "x", hits: 1, first_hit_at: NOW.toISOString() };
    expect(dueAt({ paused, updated_at: NOW.toISOString() })).toBe(Date.parse("2026-03-10T12:00:00.000Z"));
    expect(dueAt({ paused: { ...paused, until: null, hits: 3 }, updated_at: NOW.toISOString() })).toBe(NOW.getTime() + 4 * 3600_000);
  });
});

describe("a reason a person reads", () => {
  it("has no commands, no markdown and no secrets, and keeps the raw text apart", () => {
    const raw = "Error: command failed: `docker run --rm -e KEY=sk-secretvalue123456 img npm test`\n  at stack line";
    const r = plainReason(raw, ["sk-secretvalue123456"]);
    expect(r.reason).not.toMatch(/docker run|`|sk-secret/);
    expect(r.reason).toMatch(/reply here to try again/i);
    expect(r.detail ?? "").not.toContain("sk-secretvalue123456");
  });
  it("turns a sandbox start error into one plain sentence", () => {
    const e = new BootError("setup", "exit 1: some raw output with --flag", "run the thing");
    const r = plainReason(e);
    expect(r.reason).toMatch(/^The sandbox failed/);
    expect(r.reason).not.toContain("--flag");
    expect(r.detail).toContain("--flag");
  });
  it("says a missing sandbox recipe in plain words, not as an unexplained error", () => {
    const missing = plainReason(new Error("This repository has no sandbox recipe yet, so the factory cannot start the app to check a change. Run setup again to create it."));
    expect(missing.reason).toContain("no sandbox recipe");
    expect(missing.reason).not.toContain("could not explain");
    const other = plainReason(new Error("Missing /home/runner/work/app/app/.factory/definition/policy.yaml."));
    expect(other.reason).toMatch(/^A file the factory keeps in this repository is missing/);
  });
});

describe("the factory's own checks never make work", () => {
  it("knows the factory's check names", () => {
    for (const n of ["Factory-Clear", "factory/live", "policy", "software factory"]) expect(isFactoryCheckName(n)).toBe(true);
    expect(isFactoryCheckName("build")).toBe(false);
  });
  it("a suite posted by the factory's own app makes no work, and a real failure still does", async () => {
    const suite = (runs: unknown[], checks: unknown[]) => ({
      repo: "o/r",
      get: async (path: string) => (path.includes("actions/runs") ? { workflow_runs: runs } : { check_runs: checks }),
    }) as unknown as GitHub;
    expect(await failingWorkflowName(suite([], [{ name: "Factory-Clear", conclusion: "failure" }]), 5, "the-factory-app")).toBeNull();
    expect(await failingWorkflowName(suite([], []), 5, "the-factory-app")).toBeNull();
    expect(await failingWorkflowName(suite([{ name: "ci", conclusion: "failure" }], []), 5, "x")).toBe("ci");
    expect(await failingWorkflowName(suite([{ name: "factory-work", path: ".github/workflows/factory-work.yml", conclusion: "failure" }], []), 5, "x")).toBeNull();
  });
});

describe("work built on an open pull request", () => {
  function git(dir: string, ...a: string[]): string {
    return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: dir, encoding: "utf8" }).trim();
  }
  function fixture() {
    const root = mkdtempSync(join(tmpdir(), "bsf-stack-"));
    const origin = join(root, "origin.git");
    const dir = join(root, "work");
    execFileSync("git", ["init", "--bare", "-b", "main", origin], { stdio: "ignore" });
    execFileSync("git", ["clone", origin, dir], { stdio: "ignore" });
    writeFileSync(join(dir, "a.txt"), "a\n");
    git(dir, "add", "-A"); git(dir, "commit", "-m", "one"); git(dir, "push", "-u", "origin", "main");
    git(dir, "checkout", "-b", "lower");
    writeFileSync(join(dir, "b.txt"), "b1\nb2\n"); git(dir, "add", "-A"); git(dir, "commit", "-m", "lower"); git(dir, "push", "origin", "lower");
    git(dir, "checkout", "-b", "upper");
    mkdirSync(join(dir, "sub")); writeFileSync(join(dir, "sub", "c.txt"), "c\n"); git(dir, "add", "-A"); git(dir, "commit", "-m", "upper"); git(dir, "push", "origin", "upper");
    return { root, dir };
  }

  it("finds the pull request it was built on, and none when the branch only holds the default branch", async () => {
    const { root, dir } = fixture();
    try {
      const gh = { repo: "o/r", get: async () => [{ number: 4, head: { ref: "lower", repo: { full_name: "o/r" } } }] } as unknown as GitHub;
      expect(await findStackedOn({ gh, repoDir: dir, workBranch: "upper", defaultBranch: "main" })).toEqual({ pr: 4, branch: "lower" });
      // Once the lower branch is part of the default branch there is nothing left to wait for.
      git(dir, "checkout", "main"); git(dir, "merge", "--ff-only", "lower"); git(dir, "push", "origin", "main"); git(dir, "checkout", "upper");
      expect(await findStackedOn({ gh, repoDir: dir, workBranch: "upper", defaultBranch: "main" })).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);

  it("counts from where the branch left the base, not from the run's first commit", () => {
    const { root, dir } = fixture();
    try {
      const first = git(dir, "rev-parse", "main");
      expect(diffStatAgainst(dir, "main", first).stat?.filesChanged).toBe(2);
      expect(diffStatAgainst(dir, "lower", first).stat).toMatchObject({ filesChanged: 1, insertions: 1, deletions: 0 });
      expect(sameStat({ filesChanged: 1, insertions: 1, deletions: 0, summaryLine: "" }, { filesChanged: 1, insertions: 1, deletions: 0, summaryLine: "x" })).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);

  it("moves pull requests that sat on a merged branch to the default branch", async () => {
    const sent: { method: string; path: string; body: unknown }[] = [];
    const gh = {
      repo: "o/r",
      get: async () => [{ number: 9, head: { ref: "upper" }, base: { ref: "lower" } }],
      send: async (method: string, path: string, body: unknown) => { sent.push({ method, path, body }); return {}; },
    } as unknown as GitHub;
    await retargetChildren({ gh, mergedBranch: "lower", defaultBranch: "main" });
    expect(sent.some((s) => s.method === "PATCH" && /pulls\/9$/.test(s.path) && JSON.stringify(s.body).includes("main"))).toBe(true);
  });
});

describe("settings files and the live view", () => {
  const base = {
    schema: "work-item/2", id: "wi_01ARZ3NDEKTSV4RRFFQ69G5FAV", pipeline: "product_work", status: "queued", title: "t", issue: null, pr: null, branch: null,
    spec_markdown: "s", spec_version: 1, agreed_at: NOW.toISOString(), attempts: 0, spent_usd: 0, blocked_reason: null, waiting: null,
    created_at: NOW.toISOString(), updated_at: NOW.toISOString(),
  };
  it("an item saved before this change still validates, and a paused, stacked one does too", () => {
    expect(() => assertValid("work-item", base)).not.toThrow();
    expect(() => assertValid("work-item", {
      ...base,
      paused: { until: null, reason_plain: "Waiting.", hits: 1, first_hit_at: NOW.toISOString() },
      stacked_on: { pr: 3, branch: "b" },
      blocked_detail: "raw words",
      dispatch_mode: "resume",
    })).not.toThrow();
  });
  it("one line per recipe item: a newer line for the same item replaces the older one", () => {
    const live = new LivePublisher({ gh: { repo: "o/r" } as unknown as GitHub, id: "x", kind: "chat", budgetUsd: 1, debounceMs: 3_600_000 });
    live.pushStep("setup:1", "Setup 1 of 2: first. Running");
    live.pushStep("setup:1", "Setup 1 of 2: first. Done");
    live.pushStep("setup:2", "Setup 2 of 2: second. Running");
    const texts = live.snapshot().lines.map((l) => l.text);
    expect(texts).toEqual(["Setup 1 of 2: first. Done", "Setup 2 of 2: second. Running"]);
  });
});

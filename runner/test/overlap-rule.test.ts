import { describe, it, expect, vi } from "vitest";
import { runIntake, type IncomingEvent, type IntakeContext } from "../src/commands/intake.js";
import { scopeOf, scopesOverlap, knownScopesOverlap, normaliseText, filesNamedIn } from "../src/lib/scope.js";
import { closePullWithReason } from "../src/lib/github.js";
import { strayHardeningFiles } from "../src/commands/run-lifecycle.js";
import type { Policy } from "../src/lib/types.js";

const policy: Policy = {
  schema: "policy/1",
  trust: { associations: ["OWNER", "MEMBER", "COLLABORATOR"], accept_label: "factory:accept", integration_bots: [] },
  paths: { definition: [".factory/definition/**"], guardrails: [".factory/guardrails/**"], tests: ["**/*.test.*"], protected: [".github/workflows/**"] },
  pipelines: { product_work: { may_change: ["code", "tests"] }, gardening: { may_change: ["code", "tests"] }, hardening: { may_change: ["code", "tests", "guardrails:tighten"] }, definition: { may_change: ["definition"], requires: "trusted_human_approval" } },
  tests: { declared_edits: "required" },
  weakening: { requires: "trusted_human_approval", detects: ["rule_removed"] },
};
const ctx = (over: Partial<IntakeContext> = {}): IntakeContext => ({
  policy, triggers: { issues: true, comments: true, ci_failure_on_main: true, dashboard_dispatch: true },
  cursor: 0, openItems: [], prItems: { "7": { work_item: "wi_PRODUCT", pipeline: "product_work" } }, newId: () => "wi_NEW", ...over,
});
const ev = (over: Partial<IncomingEvent> = {}): IncomingEvent => ({
  id: 1, kind: "review_comment", at: "2026-11-22T10:00:00Z", actor: "philip", actor_association: "OWNER",
  body: "Please use apiClient here instead of fetch.", ref: "#7", pr: 7, url: "u", ...over,
});

describe("one overlap rule (fix 19)", () => {
  it("is shared by every pipeline", () => {
    expect(scopesOverlap(scopeOf(["a/b.js"]), scopeOf(["a"]))).toBe(true);
    expect(knownScopesOverlap(scopeOf([]), scopeOf(["a.js"]))).toBe(false);
    expect(normaliseText("  Use  ApiClient\nhere ")).toBe("use apiclient here");
    expect(filesNamedIn("x\nFiles changed: a.js, b.js and 3 more")).toEqual(["a.js", "b.js"]);
  });

  it("folds an exact duplicate correction into the open item and says where", () => {
    const open = [{ work_item: "wi_OPEN", status: "in_review", pipeline: "hardening" as const, pr: 31 }];
    const d = runIntake([ev()], ctx({ openItems: open, openItemBodies: { wi_OPEN: "> Please use   apiClient here instead of fetch." } })).decisions[0]!;
    expect(d.workItem).toBeNull();
    expect(d.openItem).toBe("wi_OPEN");
    expect(d.alsoRequested).toMatchObject({ pr: 31, sourcePr: 7, exact: true });
  });

  it("folds a correction touching the same files into the open item instead of a second PR", () => {
    const open = [{ work_item: "wi_OPEN", status: "in_review", pipeline: "hardening" as const, pr: 28 }];
    const d = runIntake(
      [ev({ id: 2, kind: "human_push", body: "tweak", files: ["eslint.config.mjs"] })],
      ctx({ openItems: open, openItemBodies: { wi_OPEN: "do a thing\nFiles changed: eslint.config.mjs" } }),
    ).decisions[0]!;
    expect(d.workItem).toBeNull();
    expect(d.alsoRequested?.exact).toBe(false);
  });

  it("still files a correction that overlaps nothing", () => {
    const open = [{ work_item: "wi_OPEN", status: "in_review", pipeline: "hardening" as const, pr: 28 }];
    const d = runIntake([ev({ body: "Please use logger here instead of console." })], ctx({ openItems: open, openItemBodies: { wi_OPEN: "unrelated" } })).decisions[0]!;
    expect(d.outcome).toBe("correction_captured");
  });

  it("explains every PR it closes, comment first", async () => {
    const calls: string[] = [];
    const gh = { repo: "o/r", send: vi.fn(async (m: string, p: string) => { calls.push(`${m} ${p}`); }) } as never;
    expect(await closePullWithReason(gh, 21, "Replaced by #24 because it conflicted.")).toBe(true);
    expect(calls).toEqual(["POST repos/o/r/issues/21/comments", "PATCH repos/o/r/pulls/21"]);
  });

  it("holds a hardening PR to the files its correction named, plus tests", async () => {
    const gh = { pullFiles: async () => [{ filename: "eslint.config.mjs" }, { filename: "test/rules.test.js" }, { filename: "package.json" }] } as never;
    expect(await strayHardeningFiles(gh, 5, { body: "x\nFiles changed: eslint.config.mjs" })).toEqual(["package.json"]);
    expect(await strayHardeningFiles(gh, 5, { body: "names no files" })).toEqual([]);
  });
});

describe("a failed triage (fix 22)", () => {
  it("treats a triage whose agent finished as a recovery, and any other failure as real", async () => {
    const { agentFinishedCleanly } = await import("../src/commands/run-lifecycle.js");
    const ok = [
      { name: "triage / activation", conclusion: "success" },
      { name: "triage / agent", conclusion: "success" },
      { name: "triage / detection", conclusion: "success" },
      { name: "triage / safe_outputs", conclusion: "success" },
      { name: "triage / conclusion", conclusion: "failure" },
    ];
    expect(agentFinishedCleanly(ok, "triage")).toBe(true);
    expect(agentFinishedCleanly(ok.map((j) => (j.name.endsWith("agent") ? { ...j, conclusion: "failure" } : j)), "triage")).toBe(false);
    expect(agentFinishedCleanly(ok.map((j) => (j.name.endsWith("detection") ? { ...j, conclusion: "failure" } : j)), "triage")).toBe(false);
    expect(agentFinishedCleanly([], "triage")).toBe(false);
  });

  it("queues the item again and says so when triage really failed", async () => {
    const { failStep } = await import("../src/commands/run-lifecycle.js");
    const sent: string[] = [];
    const gh = { repo: "o/r", send: async (m: string, p: string, b?: { body?: string }) => { sent.push(`${m} ${p} ${b?.body ?? ""}`); }, get: async () => ({}) } as never;
    const files = new Map<string, unknown>();
    const { FactoryStore } = await import("../src/lib/store.js");
    const proto = FactoryStore.prototype as unknown as Record<string, unknown>;
    const orig = { get: proto["get"], put: proto["put"], ledger: proto["ledger"] };
    proto["get"] = async () => ({ id: "wi_1", pipeline: "product_work", status: "running", source: { ref: "#9" } });
    proto["ledger"] = async () => ({ schema: "ledger/1", updated_at: "t", open: [{ work_item: "wi_1", pipeline: "product_work", status: "running" }], recent: [], merge_queue: [] });
    proto["put"] = async (c: { path: string; content: string }[]) => { for (const x of c) files.set(x.path, JSON.parse(x.content)); return "sha"; };
    try {
      const r = await failStep({ gh, workItem: "wi_1", step: "triage", runId: "1", now: "2026-11-25T10:00:00Z", jobs: [{ name: "triage / agent", conclusion: "failure" }], complete: async () => null });
      expect(r.action).toBe("requeued");
      expect(sent.some((s) => s.includes("The triage step stopped before its agent finished. Trying again in 5 minutes."))).toBe(true);
      expect(sent.some((s) => s.includes("could not read this request"))).toBe(false);
      expect((files.get("work-items/wi_1.json") as { requeues: number }).requeues).toBe(1);
    } finally {
      Object.assign(proto, { get: orig.get, put: orig.put, ledger: orig.ledger });
    }
  });

  it("names what was wrong with the output file when write-triage rejected a finished agent's file", async () => {
    const { failStep } = await import("../src/commands/run-lifecycle.js");
    const sent: string[] = [];
    const gh = {
      repo: "o/r",
      send: async (m: string, p: string, b?: { body?: string }) => { sent.push(`${m} ${p} ${b?.body ?? ""}`); },
      get: async (p: string) => {
        if (p.includes("step-errors/2-triage.json")) {
          return { content: Buffer.from(JSON.stringify({ step: "triage", detail: "needs_info names the one question to ask the author, in question" })).toString("base64"), encoding: "base64" };
        }
        return {};
      },
    } as never;
    const files = new Map<string, unknown>();
    const { FactoryStore } = await import("../src/lib/store.js");
    const { DataRefStore } = await import("../src/lib/dataref.js");
    const proto = FactoryStore.prototype as unknown as Record<string, unknown>;
    const dataProto = DataRefStore.prototype as unknown as Record<string, unknown>;
    const orig = { get: proto["get"], put: proto["put"], ledger: proto["ledger"] };
    const origReadJson = dataProto["readJson"];
    proto["get"] = async () => ({
      id: "wi_1",
      pipeline: "product_work",
      status: "running",
      runs: ["run_01J00000000000000000000001"],
      source: { ref: "#9" },
    });
    dataProto["readJson"] = async (p: string) =>
      p === "step-errors/2-triage.json"
        ? { step: "triage", detail: "needs_info names the one question to ask the author, in question" }
        : null;
    proto["ledger"] = async () => ({ schema: "ledger/1", updated_at: "t", open: [{ work_item: "wi_1", pipeline: "product_work", status: "running" }], recent: [], merge_queue: [] });
    proto["put"] = async (c: { path: string; content: string | null }[]) => { for (const x of c) files.set(x.path, x.content === null ? null : JSON.parse(x.content)); return "sha"; };
    try {
      const r = await failStep({ gh, workItem: "wi_1", step: "triage", runId: "2", now: "2026-11-25T10:00:00Z", jobs: [{ name: "triage / agent", conclusion: "failure" }], complete: async () => null });
      expect(r.action).toBe("requeued");
      expect(sent.some((s) => s.includes("output file was rejected (needs_info names the one question"))).toBe(true);
      expect(sent.some((s) => s.includes("could not read this request"))).toBe(false);
      expect(files.get("live/run_01J00000000000000000000001.json")).toBeNull();
      expect((files.get("runs/run_01J00000000000000000000001.json") as { outcome: string }).outcome).toBe("failed");
    } finally {
      Object.assign(proto, { get: orig.get, put: orig.put, ledger: orig.ledger });
      dataProto["readJson"] = origReadJson;
    }
  });
});

describe("an agent that says it could not finish is not a recovery", () => {
  it("reads report_incomplete and report_missing_tool from the agent's safe outputs", async () => {
    const { incompleteFrom } = await import("../src/commands/run-lifecycle.js");
    const jsonl = [
      '{"type":"noop","message":"x"}',
      '{"type":"report_incomplete","reason":"the bsf CLI is not installed in this runner and WORK_ITEM is unset"}',
      '{"type":"report_missing_tool","tool":"bsf","reason":"command not found"}',
      "not json",
    ].join(String.fromCharCode(10));
    expect(incompleteFrom(jsonl)).toBe("the bsf CLI is not installed in this runner and WORK_ITEM is unset; it was missing bsf: command not found");
    expect(incompleteFrom('{"type":"noop"}')).toBeNull();
    expect(incompleteFrom("")).toBeNull();
  });

  it("stops with the agent's own words even though its job ended cleanly", async () => {
    // The brainstorm agent reported that bsf was missing; gh-aw only failed
    // its closing job, which used to read as "the agent finished" and sent
    // the item on to a build that was then skipped.
    const { failStep } = await import("../src/commands/run-lifecycle.js");
    const sent: string[] = [];
    const gh = { repo: "o/r", send: async (m: string, p: string, b?: { body?: string }) => { sent.push(`${m} ${p} ${b?.body ?? ""}`); }, get: async () => ({}) } as never;
    const files = new Map<string, unknown>();
    const { FactoryStore } = await import("../src/lib/store.js");
    const { DataRefStore } = await import("../src/lib/dataref.js");
    const proto = FactoryStore.prototype as unknown as Record<string, unknown>;
    const dataProto = DataRefStore.prototype as unknown as Record<string, unknown>;
    const orig = { get: proto["get"], put: proto["put"], ledger: proto["ledger"] };
    const origReadJson = dataProto["readJson"];
    proto["get"] = async () => ({ id: "wi_1", pipeline: "product_work", status: "running", source: { ref: "#88" } });
    dataProto["readJson"] = async (p: string) =>
      p === "step-errors/7-brainstorm.json" ? { step: "brainstorm", kind: "incomplete", detail: "bsf: command not found" } : null;
    proto["ledger"] = async () => ({ schema: "ledger/1", updated_at: "t", open: [{ work_item: "wi_1", pipeline: "product_work", status: "running" }], recent: [], merge_queue: [] });
    proto["put"] = async (c: { path: string; content: string | null }[]) => { for (const x of c) files.set(x.path, x.content === null ? null : JSON.parse(x.content)); return "sha"; };
    const clean = [
      { name: "brainstorm / agent", conclusion: "success" },
      { name: "brainstorm / conclusion", conclusion: "failure" },
    ];
    try {
      const r = await failStep({ gh, workItem: "wi_1", step: "brainstorm", runId: "7", now: "2026-12-03T10:00:00Z", jobs: clean, complete: async () => null });
      expect(r.recovered).toBe(false);
      expect(r.reason).toBe("the brainstorm agent could not finish: bsf: command not found");
      expect(sent.some((s) => s.includes("could not finish, and says why: bsf: command not found"))).toBe(true);
    } finally {
      Object.assign(proto, { get: orig.get, put: orig.put, ledger: orig.ledger });
      dataProto["readJson"] = origReadJson;
    }
  });
});

describe("one comment is recorded once (fix 22)", () => {
  it("reads the comment id out of a GitHub comment URL", async () => {
    const { commentIdOf } = await import("../src/commands/intake-run.js");
    expect(commentIdOf("https://github.com/o/r/issues/9#issuecomment-4412")).toBe(4412);
    expect(commentIdOf(undefined)).toBeNull();
  });

  it("appendTurn skips a turn whose comment is already in the log", async () => {
    const { appendTurn } = await import("../src/commands/brainstorm.js");
    const { DataRefStore } = await import("../src/lib/dataref.js");
    const proto = DataRefStore.prototype as unknown as Record<string, unknown>;
    const orig = { updateJson: proto["updateJson"] };
    let puts = 0;
    const log = { schema: "brainstorm/1", work_item: "wi_1", turns: [{ at: "2026-12-04T10:00:00Z", who: "person", text: "build it", comment: 77 }], understood: null, open: [] };
    // The turn is computed on the log as read; a write happens only when there is a next value.
    proto["updateJson"] = async (_p: string, step: (cur: unknown) => { next: unknown; result: unknown }) => {
      const r = step(log);
      if (r.next !== null) puts++;
      return r.result;
    };
    try {
      await appendTurn({} as never, "wi_1", { at: "2026-12-04T10:01:00Z", who: "person", text: "build it", comment: 77 });
      expect(puts).toBe(0);
      await appendTurn({} as never, "wi_1", { at: "2026-12-04T10:02:00Z", who: "person", text: "different", comment: 78 });
      expect(puts).toBe(1);
    } finally {
      Object.assign(proto, orig);
    }
  });
});

describe("spend has one source (fix 23)", () => {
  it("agrees when the steps add up to the budget, and says how far apart when not", async () => {
    const { verifySpend, emptyBudget } = await import("../src/commands/budget.js");
    const doc = { ...emptyBudget("2026-11-25T00:00:00Z"), spent_usd: { product_work: 3.5, gardening: 0.26 } };
    const steps = [
      { at: "2026-11-25T01:00:00Z", cost_usd: 3.0 },
      { at: "2026-11-25T02:00:00Z", cost_usd: 0.76 },
      { at: "2026-10-31T02:00:00Z", cost_usd: 9 },
    ];
    expect(verifySpend(doc, steps).ok).toBe(true);
    const off = verifySpend(doc, steps.slice(0, 1));
    expect(off.ok).toBe(false);
    expect(off.difference_usd).toBeCloseTo(0.76, 4);
  });

  it("parses a budget key into run, attempt and role", async () => {
    const { parseBudgetKey } = await import("../src/commands/run-lifecycle.js");
    expect(parseBudgetKey("45708583255-1-builder-host")).toEqual({ run: "45708583255", attempt: 1, role: "builder-host" });
    expect(parseBudgetKey("nonsense")).toBeNull();
  });
});

describe("gh-aw's own report issues are not requests (fix 24)", () => {
  it("creates no event for an [aw] issue, however it is marked", async () => {
    const { normalizeEvent } = await import("../src/commands/intake-run.js");
    const base = { action: "opened", sender: { login: "github-actions[bot]", type: "Bot" } };
    const mk = (issue: Record<string, unknown>) => normalizeEvent("issues", { ...base, issue: { number: 18, user: { login: "x", type: "Bot" }, author_association: "NONE", ...issue } }, "2026-11-25T00:00:00Z");
    expect(mk({ title: "[aw] Triage: finished without a terminal safe output", labels: [{ name: "agentic-workflows" }] })).toBeNull();
    expect(mk({ title: "[aw] Verifier incomplete", labels: [] })).toBeNull();
    expect(mk({ title: "Something", body: "<!-- gh-aw-agentic-workflow: x -->", labels: [] })).toBeNull();
    expect(mk({ title: "Add a badge", labels: [] })).not.toBeNull();
  });
});

describe("PR reports (fix 28)", () => {
  it("asks for a video only when a UI path changed", async () => {
    const { needsVideo } = await import("../src/commands/pr-report.js");
    const item = { id: "wi", pipeline: "product_work", spec: { ui_change: true } };
    const ui = ["client/**"];
    expect(needsVideo(item, ["server/routes/products.js"], ui)).toBe(false);
    expect(needsVideo(item, ["client/src/App.jsx"], ui)).toBe(true);
    expect(needsVideo({ ...item, pipeline: "gardening" }, ["client/src/App.jsx"], ui)).toBe(false);
    expect(needsVideo(item, ["client/src/App.jsx"], [])).toBe(false);
  });

  it("finds the UI directories and html files in a repo", async () => {
    const { detectUiPaths, globToRegExp } = await import("../src/lib/ui-paths.js");
    const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const join = (...p: string[]): string => path.join(...p);
    const root = mkdtempSync(join(tmpdir(), "bsf-ui-"));
    mkdirSync(join(root, "client"));
    mkdirSync(join(root, "server"));
    writeFileSync(join(root, "client/package.json"), JSON.stringify({ dependencies: { react: "1", vite: "1" } }));
    writeFileSync(join(root, "server/package.json"), JSON.stringify({ dependencies: { express: "1" } }));
    writeFileSync(join(root, "index.html"), "<html></html>");
    expect(detectUiPaths(root)).toEqual(["client/**", "index.html"]);
    expect(globToRegExp("client/**").test("client/src/App.jsx")).toBe(true);
    expect(globToRegExp("client/**").test("server/x.js")).toBe(false);
  });

  it("never renders an empty Summary, and fails when nothing can stand in", async () => {
    const { renderReport, fallbackSummaryFor } = await import("../src/commands/pr-report.js");
    const item = { id: "wi", title: "T", pipeline: "product_work", spec: { goal: "Make the list sortable" } };
    const fb = fallbackSummaryFor(item, ["server/a.js"]);
    expect(fb.length).toBeGreaterThan(0);
    const reports = [{ role: "builder", report: { schema: "pr-report/1", summary: [], blocks: [] }, problems: [], degraded: [] }];
    const ok = renderReport({ repo: "o/r", kind: "change", reports, links: [], fallbackSummary: fb, footer: "f" } as never);
    expect(ok.body).toContain("Make the list sortable");
    expect(ok.problems.some((p: string) => p.startsWith("no summary"))).toBe(false);
    const bad = renderReport({ repo: "o/r", kind: "change", reports, links: [], footer: "f" } as never);
    expect(bad.problems.some((p: string) => p.startsWith("no summary"))).toBe(true);
  });
});
